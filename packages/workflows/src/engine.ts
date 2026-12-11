import { WorkflowsError, type Logger } from '@mariachi/core';
import { MemoryWorkflowAdapter, type MemoryWorkflowAdapterOptions } from './adapters/memory';
import type { WorkflowBackend, WorkflowEngineConfig } from './types';

export function createWorkflowEngine(
  config: WorkflowEngineConfig & Partial<MemoryWorkflowAdapterOptions>,
  logger: Logger,
): WorkflowBackend {
  if (config.adapter === 'memory') {
    return new MemoryWorkflowAdapter(config, logger);
  }
  if (config.adapter === 'postgres') {
    throw new WorkflowsError(
      'workflows/postgres-needs-database',
      "The Postgres workflow adapter takes the database client: createPostgresWorkflowEngine(database.db, config, logger) from '@mariachi/workflows/postgres'",
    );
  }
  if (config.adapter === 'restate') {
    throw new WorkflowsError(
      'workflows/restate-subpath',
      "The Restate workflow adapter lives on its own subpath: createRestateWorkflowEngine(config, logger) from '@mariachi/workflows/restate'",
    );
  }
  if (config.adapter === 'http') {
    throw new WorkflowsError(
      'workflows/http-subpath',
      "The HTTP workflow adapter lives on its own subpath: createHttpWorkflowEngine(config, logger) from '@mariachi/workflows/http'",
    );
  }
  throw new WorkflowsError('workflows/unknown-adapter', `Unknown workflow adapter: ${config.adapter}`);
}
