import { MODEL_KEY_NEEDED } from '@skai/shared';
import type {
  EbookInfo,
  RenameDraftRequest,
  NewCandidate,
  MergeActionRequest,
  MergeChangeText,
  MergeEstimate,
  MergeRecord,
  MergeReviewPatch,
  AuthorshipReport,
  AgentSettingsResult,
  BackgroundJob,
  AgentSummary,
  CanvasFile,
  ChangeSet,
  ChatTurn,
  ChatMessage,
  ConfigStatus,
  ConfigUpdate,
  CostEstimate,
  CoverRunRequest,
  CoverStudio,
  ImageChoice,
  ImageGenerateRequest,
  ImageRecord,
  ImageStudio,
  ListenAction,
  ListenEstimate,
  ListenStarted,
  ListenState,
  NarrationEvent,
  MissingField,
  ProjectFields,
  ProjectFileNode,
  ProjectMeta,
  ProjectState,
  PdfBuild,
  PdfBuildsState,
  PdfProfile,
  RegressionRun,
  NarrationSettings,
  SearchResults,
  FactGroup,
  SequelAction,
  SequelFacts,
  SequelPlan,
  SequelView,
  StartSequel,
  SpeechEstimate,
  SpeechVoices,
  ViewpointAnswer,
  WorkspaceNode,
  GitHubAccountState,
  GitHubOwnerOption,
  GitHubProjectStatus,
  GitHubSaveResult,
  GitHubExample,
  GitHubGetLatestResult,
  ProjectOverview,
  GitHubFirstSave,
  GitHubRepoOption,
} from '@skai/shared';
import { encodeProjectId } from '@skai/shared';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** The server's name for the error, when it has one (MODEL_KEY_NEEDED). */
    readonly code: string | null = null,
  ) {
    super(message);
  }
}

/** Set by ModelKeyDialog: asks for a key; true once one is saved (the step is repeated), false on "Go back". */
let askForModelKey: (() => Promise<boolean>) | null = null;
export function onModelKeyNeeded(ask: (() => Promise<boolean>) | null): void {
  askForModelKey = ask;
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    // The browser's own wording ("Load failed", "Failed to fetch") says nothing useful.
    if (err instanceof TypeError) throw new ApiError('Lost the connection to the SkAIWriter server before it answered. Try again.', 0);
    throw err;
  }
  const text = await res.text();
  const data: unknown = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const message =
      typeof data === 'object' && data !== null && 'error' in data && typeof data.error === 'string'
        ? data.error
        : `${res.status} ${res.statusText}`;
    const code = typeof data === 'object' && data !== null && 'code' in data && typeof data.code === 'string' ? data.code : null;
    // A step that needs a model, with no key: ask for one, then repeat the step (the server recorded nothing yet).
    if (code === MODEL_KEY_NEEDED && askForModelKey && (await askForModelKey())) return request<T>(method, url, body);
    throw new ApiError(message, res.status, code);
  }
  return data as T;
}

const p = (pid: string) => `/api/projects/${pid}`;

export const api = {
  config: () => request<ConfigStatus>('GET', '/api/config'),
  saveConfig: (update: ConfigUpdate) => request<ConfigStatus>('PUT', '/api/config', update),

  workspace: () => request<WorkspaceNode[]>('GET', '/api/workspace'),
  createFolder: (parent: string, name: string) => request<{ path: string }>('POST', '/api/workspace/folders', { parent, name }),
  createProject: (parent: string, fields: ProjectFields) =>
    request<{ path: string; pid: string }>('POST', '/api/workspace/projects', { parent, fields }),

  project: (pid: string) => request<ProjectState>('GET', p(pid)),
  search: (pid: string, words: string, older: boolean) => request<SearchResults>('GET', `${p(pid)}/search?${new URLSearchParams({ q: words, older: String(older) }).toString()}`),
  saveFields: (pid: string, fields: ProjectFields, budget: { alertUsd: number; capUsd: number }, narration: NarrationSettings) =>
    request<{ meta: ProjectMeta; missingFields: MissingField[] }>('PUT', `${p(pid)}/fields`, { fields, budget, narration }),
  setInPublication: (pid: string, path: string, included: boolean) => request<{ ok: true }>('PUT', `${p(pid)}/publication`, { path, included }),
  renameDraft: (pid: string, body: RenameDraftRequest) => request<{ version: number }>('POST', `${p(pid)}/draft/rename`, body),
  tree: (pid: string) => request<ProjectFileNode[]>('GET', `${p(pid)}/tree`),
  file: (pid: string, path: string) => request<CanvasFile>('GET', `${p(pid)}/file?path=${encodeURIComponent(path)}`),
  saveFile: (pid: string, path: string, content: string) =>
    request<{ kind: 'intent'; intentId: string } | { kind: 'saved' }>('PUT', `${p(pid)}/file`, { path, content }),
  upload: (pid: string, filename: string, content: string, note: string) =>
    request<{ intentId: string }>('POST', `${p(pid)}/upload`, { filename, content, note }),

  chat: (pid: string) => request<ChatMessage[]>('GET', `${p(pid)}/chat`),
  sendChat: (pid: string, text: string) => request<ChatTurn>('POST', `${p(pid)}/chat`, { text }),

  /* "Merge your changes" (spec §10.4): the record, an action with its inputs, its likely cost, and one change to read. */
  merge: (pid: string) => request<MergeRecord>('GET', `${p(pid)}/merge`),
  mergeAction: (pid: string, req: MergeActionRequest) => request<MergeRecord>('POST', `${p(pid)}/merge/action`, req),
  mergeReview: (pid: string, patch: MergeReviewPatch) => request<MergeRecord>('PUT', `${p(pid)}/merge/review`, patch),
  mergeEstimate: (pid: string, req: Pick<MergeActionRequest, 'action' | 'intentIds' | 'parameters'>) => request<MergeEstimate>('POST', `${p(pid)}/merge/estimate`, req),
  mergeChange: (pid: string, path: string) => request<MergeChangeText>('GET', `${p(pid)}/merge/change?path=${encodeURIComponent(path)}`),
  dropIntent: (pid: string, intentId: string, dropped: boolean) =>
    request<ChangeSet>('POST', `${p(pid)}/changeset/intents/${intentId}`, { dropped }),

  snapshots: (pid: string) => request<string[]>('GET', `${p(pid)}/snapshots`),
  saveSnapshot: (pid: string, label: string) => request<{ name: string }>('POST', `${p(pid)}/snapshots`, { label }),
  restoreSnapshot: (pid: string, name: string) =>
    request<{ savedCurrentAs: string }>('POST', `${p(pid)}/snapshots/restore`, { name }),
  rename: (pid: string, name: string, workingTitle: boolean) => request<{ path: string; pid: string }>('POST', `${p(pid)}/rename`, { name, workingTitle }),
  sequelPlan: (pid: string) => request<SequelPlan>('GET', `${p(pid)}/sequel/plan`),
  startSequel: (pid: string, body: StartSequel) => request<{ path: string; pid: string }>('POST', `${p(pid)}/sequel/start`, body),
  sequel: (pid: string) => request<SequelView>('GET', `${p(pid)}/sequel`),
  sequelFacts: (pid: string, group: FactGroup, words: string) => request<SequelFacts>('GET', `${p(pid)}/sequel/facts?${new URLSearchParams({ group, q: words }).toString()}`),
  actOnSequel: (pid: string, action: SequelAction) => request<{ view: SequelView | null }>('POST', `${p(pid)}/sequel`, action),
  clone: (pid: string, name: string) => request<{ path: string; pid: string }>('POST', `${p(pid)}/clone`, { name }),
  pdfBuilds: (pid: string) => request<PdfBuildsState>('GET', `${p(pid)}/pdf-builds`),
  createPdfProfile: (pid: string, name: string, description: string) => request<PdfProfile>('POST', `${p(pid)}/pdf-profiles`, { name, description }),
  savePdfProfile: (pid: string, slug: string, name: string, description: string) => request<PdfProfile>('PUT', `${p(pid)}/pdf-profiles/${slug}`, { name, description }),
  deletePdfProfile: (pid: string, slug: string) => request<{ ok: true }>('DELETE', `${p(pid)}/pdf-profiles/${slug}`),
  runPdfBuild: (pid: string, slug: string, note = '', remember = false) => request<PdfBuild>('POST', `${p(pid)}/pdf-builds/${slug}`, { confirmed: true, note, remember }),
  authorship: (pid: string, version?: number) => request<AuthorshipReport>('POST', `${p(pid)}/authorship`, version ? { version } : {}),
  pdfFileUrl: (pid: string, path: string) => `${p(pid)}/pdf?path=${encodeURIComponent(path)}`,
  pdfBuildUrl: (pid: string, version: number, slug: string, download = false) => `${p(pid)}/pdf-builds/${version}/${slug}/pdf${download ? '?download=1' : ''}`,

  agents: (pid: string) => request<AgentSummary[]>('GET', `${p(pid)}/agents`),
  addCandidate: (pid: string, candidate: NewCandidate) => request<{ name: string }>('POST', `${p(pid)}/agents/candidates`, candidate),
  setAgentActive: (pid: string, name: string, active: boolean) => request<{ ok: true }>('POST', `${p(pid)}/agents/${name}/active`, { active }),
  removeAgent: (pid: string, name: string) => request<{ ok: true }>('DELETE', `${p(pid)}/agents/${name}`),
  resetAgentSettings: (pid: string, name: string) => request<AgentSettingsResult>('POST', `${p(pid)}/agents/${name}/settings/reset`),
  estimateRegression: (pid: string, name: string) => request<CostEstimate>('POST', `${p(pid)}/agents/${name}/regression/estimate`),
  runRegression: (pid: string, name: string) => request<RegressionRun>('POST', `${p(pid)}/agents/${name}/regression`, { confirmed: true }),
  characters: (pid: string) => request<string[]>('GET', `${p(pid)}/characters`),
  viewpoint: (pid: string, body: { character: string; time: string; place: string; question: string }) =>
    request<ViewpointAnswer>('POST', `${p(pid)}/viewpoint`, body),
  agentsBrief: (pid: string) => request<{ name: string; objective: string; role: string }[]>('GET', `${p(pid)}/agents/brief`),
  importAgents: (pid: string, sourcePid: string, names: string[]) =>
    request<{ imported: string[] }>('POST', `${p(pid)}/agents/import`, { sourcePid, names }),

  jobs: (pid: string) => request<BackgroundJob[]>('GET', `${p(pid)}/jobs`),
  cancelJob: (pid: string, id: string) => request<BackgroundJob>('POST', `${p(pid)}/jobs/${id}/cancel`),

  speechVoices: () => request<SpeechVoices>('GET', '/api/speech/voices'),
  estimateSpeech: (pid: string, text: string, voice?: string, name?: string) => request<SpeechEstimate>('POST', `${p(pid)}/speech/estimate`, { text, voice, name }),
  estimateBookAudio: (pid: string, voice?: string) => request<SpeechEstimate>('POST', `${p(pid)}/speech/book/estimate`, { voice }),
  startBookAudio: (pid: string, voice?: string) => request<BackgroundJob>('POST', `${p(pid)}/speech/book`, { voice, confirmed: true }),
  bookAudio: (pid: string) => request<BackgroundJob | null>('GET', `${p(pid)}/speech/book`),
  audioUrl: (pid: string, path: string) => `${p(pid)}/audio?path=${encodeURIComponent(path)}`,
  speak: async (pid: string, text: string, voice?: string, name?: string): Promise<Blob> => {
    const res = await fetch(`${p(pid)}/speech`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, voice, name, confirmed: true }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new ApiError(body?.error ?? `${res.status} ${res.statusText}`, res.status);
    }
    return res.blob();
  },
  estimateListen: (pid: string, path: string, voice?: string) => request<ListenEstimate>('POST', `${p(pid)}/listen/estimate`, { path, voice }),
  startListen: (pid: string, path: string, sdp: string, limitUsd: number) =>
    request<ListenStarted>('POST', `${p(pid)}/listen`, { path, sdp, limitUsd, confirmed: true }),
  listenNarration: (pid: string, sid: string, event: NarrationEvent, passage: number) =>
    request<ListenState>('POST', `${p(pid)}/listen/${sid}/narration`, { event, passage }),
  listenCommand: (pid: string, sid: string, action: ListenAction) =>
    request<ListenState>('POST', `${p(pid)}/listen/${sid}/command`, { action }),
  /** Server-sent events: the session's state on every change. */
  listenSession: (pid: string, sid: string) => request<ListenState>('GET', `${p(pid)}/listen/${sid}`),
  ebookInfo: (pid: string) => request<EbookInfo>('GET', `${p(pid)}/ebook`),
  ebookUrl: (pid: string) => `${p(pid)}/ebook/file`,
  publishZipUrl: (pid: string) => `${p(pid)}/publish/zip`,
  gitHubAccount: () => request<GitHubAccountState>('GET', '/api/github'),
  gitHubSignIn: () => request<GitHubAccountState>('POST', '/api/github/sign-in'),
  gitHubCancelSignIn: () => request<GitHubAccountState>('POST', '/api/github/sign-in/cancel'),
  gitHubSignOut: () => request<GitHubAccountState>('POST', '/api/github/sign-out'),
  gitHubOwners: () => request<GitHubOwnerOption[]>('GET', '/api/github/owners'),
  overview: (pid: string) => request<ProjectOverview>('GET', `${p(pid)}/overview`),
  gitHubStatus: (pid: string, fresh = false) => request<GitHubProjectStatus>('GET', `${p(pid)}/github${fresh ? '?fresh=1' : ''}`),
  getLatestFromGitHub: (pid: string, setAsideLocal: boolean) => request<GitHubGetLatestResult>('POST', `${p(pid)}/github/get-latest`, { setAsideLocal }),
  saveToGitHub: (pid: string, first: GitHubFirstSave | null) => request<GitHubSaveResult>('POST', `${p(pid)}/github/save`, { first }),
  gitHubRepos: () => request<GitHubRepoOption[]>('GET', '/api/github/repos'),
  gitHubExamples: () => request<GitHubExample[]>('GET', '/api/github/examples'),
  openFromGitHub: (url: string, parent = '') => request<{ path: string; pid: string }>('POST', '/api/github/open', { url, parent }),
  coverStudio: (pid: string) => request<CoverStudio>('GET', `${p(pid)}/covers`),
  makeCover: (pid: string, body: Omit<CoverRunRequest, 'confirmed'>) => request<CoverStudio>('POST', `${p(pid)}/covers`, { ...body, confirmed: true }),
  chooseCover: (pid: string, n: number) => request<CoverStudio>('POST', `${p(pid)}/covers/${n}/current`),
  coverUrl: (pid: string, n: number, kind: 'png' | 'pdf' | 'art', download = false) => `${p(pid)}/covers/${n}/${kind}${download ? '?download=1' : ''}`,
  imageStudio: (pid: string) => request<ImageStudio>('GET', `${p(pid)}/images`),
  saveImageStyle: (pid: string, style: string) => request<{ style: string }>('PUT', `${p(pid)}/images/style`, { style }),
  generateImage: (pid: string, body: Omit<ImageGenerateRequest, 'confirmed'>) => request<ImageRecord>('POST', `${p(pid)}/images`, { ...body, confirmed: true }),
  image: (pid: string, id: string) => request<ImageRecord>('GET', `${p(pid)}/images/${id}`),
  chooseImage: (pid: string, id: string, attempt: number) => request<ImageChoice>('POST', `${p(pid)}/images/${id}/choose`, { attempt }),
  /** The picture as a version shows it (or as it stands now, with no version). `bust` changes when the choice does. */
  pictureUrl: (pid: string, id: string, version?: number, bust?: string | number) =>
    `${p(pid)}/images/${id}/picture${version || bust ? `?${new URLSearchParams({ ...(version ? { version: String(version) } : {}), ...(bust ? { v: String(bust) } : {}) }).toString()}` : ''}`,
  attemptUrl: (pid: string, id: string, n: number) => `${p(pid)}/images/${id}/attempts/${n}`,
  listenEventsUrl: (pid: string, sid: string) => `${p(pid)}/listen/${sid}/events`,
  estimateDerivative: (pid: string) => request<CostEstimate>('POST', `${p(pid)}/derive/estimate`),
  derive: (pid: string, kind: string, instructions: string) =>
    request<{ path: string; title: string }>('POST', `${p(pid)}/derive`, { kind, instructions, confirmed: true }),
};
