import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Kind, parse, print } from 'graphql';
import { workingDirectoryTypeDefs } from './working-directory.js';

const CONTRACT = readFileSync(resolve(process.cwd(), '../../contracts/controller-workspace.graphql'), 'utf-8');

const COMPARED_DEFINITIONS = [
  'WorkingDirectory',
  'ControllerWorkspace',
  'FolderEntry',
  'GitRepoInfo',
  'WorkingDirectoryWorktree',
  'WorkspaceWorktree',
  'WorktreeDeleteFailure',
  'DeleteWorktreeResult',
  'CreateWorkingDirectoryInput',
  'CreateWorkspaceInput',
] as const;

function definitionPrint(source: string, name: string): string {
  const document = parse(source);
  const definition = document.definitions.find(
    (entry) =>
      (entry.kind === Kind.OBJECT_TYPE_DEFINITION ||
        entry.kind === Kind.INPUT_OBJECT_TYPE_DEFINITION) &&
      (entry as { name?: { value: string } }).name?.value === name,
  );
  if (!definition) throw new Error(`${name} not found`);
  return print(definition);
}

function operationFields(source: string, operation: 'Query' | 'Mutation'): string[] {
  const document = parse(source);
  const fields: Array<{ name: string; fieldCount?: number }> = [];
  for (const definition of document.definitions) {
    if (
      (definition.kind === Kind.OBJECT_TYPE_DEFINITION ||
        definition.kind === Kind.OBJECT_TYPE_EXTENSION) &&
      definition.name.value === operation
    ) {
      for (const field of definition.fields ?? []) {
        fields.push({ name: field.name.value });
      }
    }
  }
  return fields.map((field) => field.name);
}

describe('working-directory schema 契约守卫（T-WDC3）', () => {
  it.each(COMPARED_DEFINITIONS)('%s 与契约逐字段一致', (name) => {
    expect(definitionPrint(workingDirectoryTypeDefs, name)).toBe(definitionPrint(CONTRACT, name));
  });

  it('Query/Mutation canonical 操作与旧别名均存在且字段集一致', () => {
    expect(operationFields(workingDirectoryTypeDefs, 'Query')).toEqual(
      operationFields(CONTRACT, 'Query'),
    );
    expect(operationFields(workingDirectoryTypeDefs, 'Mutation')).toEqual(
      operationFields(CONTRACT, 'Mutation'),
    );
    for (const canonical of [
      'workingDirectories',
      'visibleWorkingDirectories',
      'workingDirectoryWorktrees',
      'createWorkingDirectory',
      'deleteWorkingDirectory',
      'clearWorkingDirectories',
      'toggleWorkingDirectory',
      'setWorkingDirectoryDefaultBranch',
    ]) {
      expect(workingDirectoryTypeDefs).toContain(canonical);
    }
    for (const legacy of [
      'controllerWorkspaces',
      'workspaces',
      'workspaceWorktrees',
      'createWorkspace',
      'deleteWorkspace',
      'clearWorkspaces',
      'toggleWorkspace',
      'setWorkspaceDefaultBranch',
    ]) {
      expect(workingDirectoryTypeDefs).toContain(legacy);
      expect(workingDirectoryTypeDefs).toMatch(new RegExp(`${legacy}[\\s\\S]{0,300}@deprecated`));
    }
    expect(workingDirectoryTypeDefs).toContain('workingDirectoryId: ID, workspaceId: ID');
  });
});
