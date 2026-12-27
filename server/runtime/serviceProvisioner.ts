import net from 'node:net';
import { getSandboxResourceLimits, type SandboxResourceLimits } from './isolation';
import { computeRuntimeResourceBudget, type RuntimeResourceBudget } from './resourceBudget';
import type { ProjectRuntimeAdapterId } from './projectRuntimeAdapters';

export type ProjectNetworkPolicy = 'none' | 'loopback-only' | 'egress-allowlist';

export interface ProjectServiceAllocation {
  projectId: string;
  adapterId: ProjectRuntimeAdapterId;
  port: number;
  host: '127.0.0.1';
  postgresSchema: string;
  postgresDsnTemplate: string;
  redisEnabled: boolean;
  redisStatus: 'configured' | 'not-running' | 'not-required';
  redisKeyPrefix: string;
  networkPolicy: ProjectNetworkPolicy;
  resourceLimits: SandboxResourceLimits;
  resourceBudget: Pick<
    RuntimeResourceBudget,
    'sandboxCpuPerProcess' | 'sandboxMemoryPerProcessMb' | 'sandboxMaxProcsPerProcess' | 'maxConcurrentSandboxes'
  >;
  allocatedAt: string;
}

const allocations = new Map<string, ProjectServiceAllocation>();
const reservedPorts = new Set<number>();

function sanitizeSchemaIdent(projectId: string): string {
  const cleaned = projectId.toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/_+/g, '_').slice(0, 42);
  return `tenant_${cleaned || 'project'}`;
}

function isTcpPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.listen({ host: '127.0.0.1', port }, () => {
      server.close(() => resolve(true));
    });
  });
}

async function allocateFreeLoopbackPort(preferredPort: number): Promise<number> {
  const start = preferredPort >= 1024 && preferredPort <= 65000 ? preferredPort : 4100;
  for (let offset = 0; offset < 64; offset += 1) {
    const candidate = start + offset;
    if (reservedPorts.has(candidate)) continue;
    if (await isTcpPortFree(candidate)) {
      reservedPorts.add(candidate);
      return candidate;
    }
  }
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0 }, () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      server.close(() => {
        if (port > 0) {
          reservedPorts.add(port);
          resolve(port);
        } else {
          reject(new Error('Gagal mengalokasikan port loopback bebas untuk sandbox proyek.'));
        }
      });
    });
  });
}

export function resolveProjectNetworkPolicy(opts: {
  sandboxNetworkEnabled?: boolean;
  permissionMode?: string | null;
}): ProjectNetworkPolicy {
  if (process.env.CARMEN_SANDBOX_OFFLINE_ONLY === '1') {
    return 'none';
  }
  if (opts.sandboxNetworkEnabled) {
    return 'egress-allowlist';
  }
  if (opts.permissionMode === 'plan' || opts.permissionMode === 'strict') {
    return 'none';
  }
  return 'loopback-only';
}

export async function provisionProjectServicesAsync(params: {
  projectId: string;
  adapterId: ProjectRuntimeAdapterId;
  preferredPort?: number;
  optionalServices?: readonly ('postgres' | 'redis')[];
  sandboxNetworkEnabled?: boolean;
  permissionMode?: string | null;
}): Promise<ProjectServiceAllocation> {
  const existing = allocations.get(params.projectId);
  if (existing && existing.adapterId === params.adapterId) {
    return existing;
  }
  if (existing) {
    reservedPorts.delete(existing.port);
    allocations.delete(params.projectId);
  }

  const port = await allocateFreeLoopbackPort(params.preferredPort || 4100);
  const needsRedis = Boolean(params.optionalServices?.includes('redis'));
  const redisUrl = (process.env.REDIS_URL || process.env.CARMEN_REDIS_URL || '').trim();
  const postgresSchema = sanitizeSchemaIdent(params.projectId);
  const resourceLimits = getSandboxResourceLimits();
  const budget = computeRuntimeResourceBudget();

  const allocation: ProjectServiceAllocation = {
    projectId: params.projectId,
    adapterId: params.adapterId,
    port,
    host: '127.0.0.1',
    postgresSchema,
    postgresDsnTemplate: `postgresql://postgres:postgres@127.0.0.1:5432/app?options=-csearch_path%3D${postgresSchema}`,
    redisEnabled: Boolean(redisUrl),
    redisStatus: !needsRedis ? 'not-required' : redisUrl ? 'configured' : 'not-running',
    redisKeyPrefix: `carmen:${params.projectId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32)}:`,
    networkPolicy: resolveProjectNetworkPolicy({
      sandboxNetworkEnabled: params.sandboxNetworkEnabled,
      permissionMode: params.permissionMode,
    }),
    resourceLimits,
    resourceBudget: {
      sandboxCpuPerProcess: budget.sandboxCpuPerProcess,
      sandboxMemoryPerProcessMb: budget.sandboxMemoryPerProcessMb,
      sandboxMaxProcsPerProcess: budget.sandboxMaxProcsPerProcess,
      maxConcurrentSandboxes: budget.maxConcurrentSandboxes,
    },
    allocatedAt: new Date().toISOString(),
  };
  allocations.set(params.projectId, allocation);
  return allocation;
}

export function getProjectServiceAllocation(projectId: string): ProjectServiceAllocation | null {
  return allocations.get(projectId) || null;
}

export function releaseProjectServices(projectId: string): boolean {
  const existing = allocations.get(projectId);
  if (!existing) return false;
  reservedPorts.delete(existing.port);
  allocations.delete(projectId);
  return true;
}

export function listAllocatedProjectServices(): ProjectServiceAllocation[] {
  return Array.from(allocations.values());
}
