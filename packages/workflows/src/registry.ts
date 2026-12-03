import { WorkflowsError } from '@mariachi/core';
import type { WorkflowDefinition } from './types';

/**
 * Versioned registry of workflow definitions.
 * Multiple versions of the same workflow name can be registered concurrently so
 * in-flight v1 runs drain on v1 while new runs start on v2.
 */
export class WorkflowRegistry {
  private readonly byKey = new Map<string, WorkflowDefinition>();
  private readonly versionsByName = new Map<string, number[]>();

  register<TInput, TOutput>(definition: WorkflowDefinition<TInput, TOutput>): void {
    const key = `${definition.name}@${definition.version}`;
    this.byKey.set(key, definition as WorkflowDefinition);
    const list = this.versionsByName.get(definition.name) ?? [];
    if (!list.includes(definition.version)) {
      list.push(definition.version);
      list.sort((a, b) => a - b);
      this.versionsByName.set(definition.name, list);
    }
  }

  get(name: string, version?: number): WorkflowDefinition | undefined {
    if (version !== undefined) {
      return this.byKey.get(`${name}@${version}`);
    }
    const versions = this.versionsByName.get(name);
    if (!versions || versions.length === 0) return undefined;
    const latest = versions[versions.length - 1];
    return this.byKey.get(`${name}@${latest}`);
  }

  require(name: string, version?: number): WorkflowDefinition {
    const def = this.get(name, version);
    if (!def) {
      const label = version !== undefined ? `${name}@${version}` : name;
      throw new WorkflowsError('workflows/not-found', `Workflow "${label}" is not registered`);
    }
    return def;
  }

  latestVersion(name: string): number | undefined {
    const versions = this.versionsByName.get(name);
    if (!versions || versions.length === 0) return undefined;
    return versions[versions.length - 1];
  }

  listDefinitions(): Array<{ name: string; version: number }> {
    const out: Array<{ name: string; version: number }> = [];
    for (const def of this.byKey.values()) {
      out.push({ name: def.name, version: def.version });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name) || a.version - b.version);
  }
}
