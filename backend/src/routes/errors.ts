import type { FastifyError, FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { createLogger } from '../logger';
import { StorageExistsError, StorageNotFoundError, StoragePathError } from '../storage/types';
import { FolderRuleError } from '../projects/projectStore';
import { WorkspaceError } from '../projects/workspace';
import { ChangeSetError } from '../changesets/service';
import { MergeMoveError } from '../changesets/mergeMoves';
import { ExclusionError } from '../changesets/review';
import { PdfBuildError } from '../build/pdfBuild';
import { CoverError, CoverNotFoundError } from '../build/cover';
import { EbookError } from '../build/ebook';
import { PublishError } from '../build/publish';
import { ProfileError } from '../build/profiles';
import { ProvenanceError } from '../changesets/provenance';
import { SequelError } from '../producer/sequelState';
import { SpeechError } from '../producer/speech';
import { ListenError, ListenNotFoundError } from '../producer/listen';
import { ImageError, ImageNotFoundError } from '../projects/pictures';
import { ImageRefusedError } from '../providers/image';
import { PronunciationFileError } from '../projects/pronunciation';
import { AgentOutputError, BudgetExceededError } from '../agents/runner';
import { AgentDefinitionError } from '../agents/definitions';
import { LlmRefusalError, LlmTruncatedError, NoModelKeyError, ProviderNotConfiguredError } from '../providers/llm/types';
import { MODEL_KEY_NEEDED } from '@skai/shared';
import { GitHubNotSignedInError, GitHubSaveError } from '../projects/github';
import { GitHubError } from '../providers/github';
import { GitRemoteError } from '../providers/git';

const log = createLogger('Http');

export class NotFoundError extends Error {}

function statusFor(err: unknown): number {
  if (err instanceof ZodError || err instanceof StoragePathError) return 400;
  if (err instanceof NotFoundError || err instanceof StorageNotFoundError || err instanceof ListenNotFoundError || err instanceof ImageNotFoundError || err instanceof CoverNotFoundError) return 404;
  if (
    err instanceof ChangeSetError ||
    err instanceof MergeMoveError ||
    err instanceof ExclusionError ||
    err instanceof PdfBuildError ||
    err instanceof CoverError ||
    err instanceof EbookError ||
    err instanceof PublishError ||
    err instanceof ProfileError ||
    err instanceof ProvenanceError ||
    err instanceof SpeechError ||
    err instanceof SequelError ||
    err instanceof ListenError ||
    err instanceof ImageError ||
    err instanceof PronunciationFileError ||
    err instanceof FolderRuleError ||
    err instanceof WorkspaceError ||
    err instanceof StorageExistsError ||
    err instanceof GitHubSaveError
  )
    return 409;
  if (err instanceof BudgetExceededError) return 402;
  if (err instanceof ProviderNotConfiguredError || err instanceof AgentDefinitionError || err instanceof GitHubNotSignedInError) return 412;
  if (err instanceof GitHubError || err instanceof GitRemoteError) return 502;
  if (err instanceof LlmRefusalError || err instanceof LlmTruncatedError || err instanceof AgentOutputError || err instanceof ImageRefusedError) return 502;
  return 500;
}

export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError | Error, _req, reply) => {
    const status = 'statusCode' in err && typeof err.statusCode === 'number' ? err.statusCode : statusFor(err);
    if (status >= 500) log.error({ err }, 'Request failed');
    const message =
      err instanceof ZodError ? err.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ') : err.message;
    void reply.status(status).send({ error: message, ...(err instanceof NoModelKeyError ? { code: MODEL_KEY_NEEDED } : {}) });
  });
}
