import { describe, it, expect } from 'vitest';
import { InMemoryContainerRepository } from '../repositories/container-repository.js';
import { InMemoryK8sClient } from './k8s-client.js';
import { K8sJobManager } from './k8s-job-manager.js';
import { TokenService } from './token-service.js';
import { ContainerService } from './container-service.js';
import { logger } from '../observability/logger.js';

describe('ContainerService dynamic image & containerKey', () => {
  const createHarness = () => {
    const repo = new InMemoryContainerRepository();
    const k8s = new InMemoryK8sClient();
    const jobManager = new K8sJobManager(k8s, {
      namespace: 'zag-cloud',
      image: 'registry.example.com/zero-tools/worker:latest',
      publicWsEndpoint: 'ws://localhost:8003',
    });
    const tokenService = new TokenService(repo);
    const service = new ContainerService(
      repo,
      tokenService,
      jobManager,
      {
        namespace: 'zag-cloud',
        image: 'registry.example.com/zero-tools/worker:latest',
        connectTimeoutMs: 60_000,
        shutdownGraceMs: 10_000,
      },
      logger.child({ component: 'test' }),
    );
    return { repo, k8s, service };
  };

  it('T-CC-C1: uses custom image and containerKey in K8s Job manifest and persisted entity', async () => {
    const { k8s, service } = createHarness();
    const entity = await service.start('idle', null, [], [], {
      image: 'registry.example.com/zero-tools/worker-nixos:latest',
      containerKey: 'nixos-container',
    });

    expect(entity.image).toBe('registry.example.com/zero-tools/worker-nixos:latest');
    expect(entity.containerKey).toBe('nixos-container');
    expect(k8s.createdManifests).toHaveLength(1);
    expect(k8s.createdManifests[0]!.spec.template.spec.containers[0]!.image).toBe(
      'registry.example.com/zero-tools/worker-nixos:latest',
    );
  });

  it('T-CC-C2: falls back to default workerImage and null containerKey when omitted', async () => {
    const { k8s, service } = createHarness();
    const entity = await service.start('idle', null, [], []);

    expect(entity.image).toBe('registry.example.com/zero-tools/worker:latest');
    expect(entity.containerKey).toBeNull();
    expect(k8s.createdManifests[0]!.spec.template.spec.containers[0]!.image).toBe(
      'registry.example.com/zero-tools/worker:latest',
    );
  });
});
