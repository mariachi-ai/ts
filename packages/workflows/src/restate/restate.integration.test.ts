import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { RestateHttpTransport } from './index';

/**
 * Pinned Restate server container image (Spec §2: pinned to an exact release >= 2 weeks old).
 * Runs when `RESTATE_INTEGRATION=1` (or `RESTATE_INGRESS_URL` is provided) so offline/CI
 * environments without registry access aren't blocked while integration runs test against
 * the real Restate server.
 */
export const RESTATE_PINNED_IMAGE = 'docker.restate.dev/restatedev/restate:1.5.4';

const shouldRun = Boolean(process.env.RESTATE_INTEGRATION || process.env.RESTATE_INGRESS_URL);

describe.skipIf(!shouldRun)('@mariachi/workflows/restate integration (pinned Restate container)', () => {
  let container: StartedTestContainer | undefined;
  let ingressUrl: string;
  let adminUrl: string;

  beforeAll(async () => {
    if (process.env.RESTATE_INGRESS_URL) {
      ingressUrl = process.env.RESTATE_INGRESS_URL;
      adminUrl = process.env.RESTATE_ADMIN_URL ?? ingressUrl.replace(':8080', ':9070');
      return;
    }
    container = await new GenericContainer(RESTATE_PINNED_IMAGE)
      .withExposedPorts(8080, 9070)
      .withWaitStrategy(Wait.forHttp('/health', 9070).forStatusCode(200))
      .start();
    const host = container.getHost();
    ingressUrl = `http://${host}:${container.getMappedPort(8080)}`;
    adminUrl = `http://${host}:${container.getMappedPort(9070)}`;
  }, 180_000);

  afterAll(async () => {
    await container?.stop();
  });

  it('connects to the pinned Restate server admin/ingress health endpoints', async () => {
    const transport = new RestateHttpTransport({
      ingressUrl,
      adminUrl,
      serviceName: 'MariachiWorkflowOrchestrator',
    });
    expect(await transport.isHealthy()).toBe(true);

    // Verify Restate Admin API responds with deployment list JSON
    const res = await fetch(`${adminUrl}/deployments`);
    expect(res.ok).toBe(true);
    const body = (await res.json()) as { deployments?: unknown[] };
    expect(Array.isArray(body.deployments)).toBe(true);
  });
});
