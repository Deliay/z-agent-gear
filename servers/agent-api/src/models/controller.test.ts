import { describe, it, expect } from 'vitest';
import {
  DEFAULT_MAX_CONCURRENT_WORKFLOWS,
  MAX_MAX_CONCURRENT_WORKFLOWS,
  MIN_MAX_CONCURRENT_WORKFLOWS,
  normalizeMaxConcurrentWorkflows,
} from './controller.js';

describe('Controller.maxConcurrentWorkflows defaults & normalization', () => {
  it('exports defaults 2 and range 1..100', () => {
    expect(DEFAULT_MAX_CONCURRENT_WORKFLOWS).toBe(2);
    expect(MIN_MAX_CONCURRENT_WORKFLOWS).toBe(1);
    expect(MAX_MAX_CONCURRENT_WORKFLOWS).toBe(100);
  });

  it('normalizes missing / invalid values to 2 and keeps valid integers', () => {
    expect(normalizeMaxConcurrentWorkflows(undefined)).toBe(2);
    expect(normalizeMaxConcurrentWorkflows(null)).toBe(2);
    expect(normalizeMaxConcurrentWorkflows(0)).toBe(2);
    expect(normalizeMaxConcurrentWorkflows(101)).toBe(2);
    expect(normalizeMaxConcurrentWorkflows(1.5)).toBe(2);
    expect(normalizeMaxConcurrentWorkflows('3')).toBe(2);
    expect(normalizeMaxConcurrentWorkflows(1)).toBe(1);
    expect(normalizeMaxConcurrentWorkflows(100)).toBe(100);
  });
});
