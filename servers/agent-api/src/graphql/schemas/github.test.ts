import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Kind, parse, print, type DocumentNode, type FieldDefinitionNode } from 'graphql';
import { githubTypeDefs } from './github.js';

const contractSdl = readFileSync(resolve(process.cwd(), '../../contracts/github.graphql'), 'utf-8');
const contractDoc = parse(contractSdl);
const schemaDoc = parse(githubTypeDefs);

function enumValues(document: DocumentNode, name: string): string[] {
  const definition = document.definitions.find(
    (entry) => entry.kind === Kind.ENUM_TYPE_DEFINITION && (entry as { name?: { value: string } }).name?.value === name,
  );
  expect(definition, `enum ${name}`).toBeDefined();
  return ((definition as { values?: Array<{ name: { value: string } }> }).values ?? []).map(
    (value) => value.name.value,
  );
}

function objectFields(document: DocumentNode, name: string): Map<string, string> {
  const definition = document.definitions.find(
    (entry) =>
      (entry.kind === Kind.OBJECT_TYPE_DEFINITION || entry.kind === Kind.OBJECT_TYPE_EXTENSION) &&
      (entry as { name?: { value: string } }).name?.value === name,
  );
  expect(definition, `type ${name}`).toBeDefined();
  const fields = ((definition as { fields?: FieldDefinitionNode[] }).fields ?? []);
  return new Map(fields.map((field) => [field.name.value, print(field).trim()]));
}

function inputFields(document: DocumentNode, name: string): Map<string, string> {
  const definition = document.definitions.find(
    (entry) => entry.kind === Kind.INPUT_OBJECT_TYPE_DEFINITION && (entry as { name?: { value: string } }).name?.value === name,
  );
  expect(definition, `input ${name}`).toBeDefined();
  const fields = ((definition as { fields?: FieldDefinitionNode[] }).fields ?? []);
  return new Map(fields.map((field) => [field.name.value, print(field).trim()]));
}

function queryField(document: DocumentNode, name: string): FieldDefinitionNode | undefined {
  for (const definition of document.definitions) {
    const isQuery =
      (definition.kind === Kind.OBJECT_TYPE_DEFINITION || definition.kind === Kind.OBJECT_TYPE_EXTENSION) &&
      (definition as { name?: { value: string } }).name?.value === 'Query';
    if (!isQuery) continue;
    const fields = ((definition as { fields?: FieldDefinitionNode[] }).fields ?? []);
    const found = fields.find((field) => field.name.value === name);
    if (found) return found;
  }
  return undefined;
}

describe('contracts/github.graphql ↔ agent-api schema 双写守卫（GitHub Tracker）', () => {
  it('全部 Tracker 枚举逐项一致且不存在 GITHUB_REPO_NOT_FOUND', () => {
    for (const name of [
      'RepoListState',
      'GitHubTrackerSource',
      'RepoIssueState',
      'RepoPullRequestState',
      'RepoCheckStatus',
      'RepoCheckConclusion',
      'GitHubTrackerErrorCode',
    ]) {
      const contractValues = enumValues(contractDoc, name);
      expect(enumValues(schemaDoc, name)).toEqual(contractValues);
    }
    expect(enumValues(schemaDoc, 'GitHubTrackerErrorCode')).not.toContain('GITHUB_REPO_NOT_FOUND');
    expect(enumValues(contractDoc, 'GitHubTrackerErrorCode')).not.toContain('GITHUB_REPO_NOT_FOUND');
    expect(enumValues(schemaDoc, 'GitHubTrackerErrorCode')).toContain('GITHUB_SCOPE_INSUFFICIENT');
    expect(enumValues(schemaDoc, 'GitHubTrackerErrorCode')).toContain('PR_SESSION_MISMATCH');
  });

  it('全部 Repo* / WorkingDirectoryGitHubRepo 字段名、类型与可空性逐项一致', () => {
    const typeNames = [
      'RepoIssueLabel',
      'RepoLabelList',
      'RepoIssueSummary',
      'RepoIssueComment',
      'RepoIssueDetail',
      'RepoIssueConnection',
      'RepoPullRequestSummary',
      'RepoCheckRun',
      'RepoReviewComment',
      'RepoReviewThread',
      'RepoPullRequestDetail',
      'RepoPullRequestConnection',
      'WorkingDirectoryGitHubRepo',
    ];
    for (const name of typeNames) {
      const contract = objectFields(contractDoc, name);
      const schema = objectFields(schemaDoc, name);
      expect([...schema.keys()].sort()).toEqual([...contract.keys()].sort());
      for (const [field, printed] of contract) {
        expect(schema.get(field), `${name}.${field}`).toBe(printed);
      }
    }
    // RepoPullRequestDetail 仅含 reviewThreadsTruncated / checkRunsTruncated，无 commentsTruncated
    expect(objectFields(schemaDoc, 'RepoPullRequestDetail').has('commentsTruncated')).toBe(false);
    expect(objectFields(contractDoc, 'RepoPullRequestDetail').has('commentsTruncated')).toBe(false);
    expect(objectFields(schemaDoc, 'RepoIssueDetail').has('commentsTruncated')).toBe(true);
  });

  it('workingDirectoryGitHubRepo 与五个 Tracker Query 签名（含默认值）一致', () => {
    for (const name of [
      'workingDirectoryGitHubRepo',
      'repoIssues',
      'repoIssueDetail',
      'repoPullRequests',
      'repoPullRequestDetail',
      'repoLabels',
    ]) {
      const contract = queryField(contractDoc, name);
      const schema = queryField(schemaDoc, name);
      expect(contract, `contractQuery.${name}`).toBeDefined();
      expect(schema, `schemaQuery.${name}`).toBeDefined();
      expect(print(schema!).replace(/\s+/g, ' ').trim()).toBe(
        print(contract!).replace(/\s+/g, ' ').trim(),
      );
    }
  });

  it('既有 GitHub 账号/提交设置契约不回归', () => {
    for (const name of ['GitHubAccount', 'GitHubInstallation', 'GitHubAppUrl', 'CommitSettings']) {
      expect(objectFields(schemaDoc, name).size).toBeGreaterThan(0);
    }
    expect(queryField(schemaDoc, 'githubAccounts')).toBeDefined();
    expect(queryField(schemaDoc, 'commitSettings')).toBeDefined();
    expect(queryField(schemaDoc, 'personalGithubAccounts')).toBeDefined();
  });
});
