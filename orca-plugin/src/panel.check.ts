import { defineCheck } from 'orca/testing';
import type { SnapshotResponse } from './protocol.js';

const populatedSnapshot: SnapshotResponse = {
  storage: {
    diskTotalBytes: 1_000_000_000_000,
    diskUsedBytes: 720_000_000_000,
    diskFreeBytes: 280_000_000_000,
    diskUsedPercent: 72,
    totalLocalRepoBytes: 42_500_000_000,
    recoverableBytes: 8_200_000_000,
    localCount: 4,
    dehydratedCount: 1,
    shelvedCount: 2,
    cloudCount: 5,
    warningCount: 1,
    acceleratedBy: 'rust',
    scanDurationMs: 420,
  },
  orcaProjects: [
    {
      orcaProjectId: 'proj-1',
      orcaHostId: null,
      orcaName: 'contextManagement',
      orcaPath: '/Users/milankinzy/Documents/contextManagement',
      orcaHidden: false,
      workspaceIds: ['ws-1'],
      repoName: 'contextManagement',
      state: 'local',
      starred: true,
      localBytes: 1_200_000_000,
      branch: 'main',
      dirty: false,
      githubRepo: 'mikiagent/reposhelf',
      hasWarningTriangle: false,
    },
    {
      orcaProjectId: 'proj-2',
      orcaHostId: null,
      orcaName: 'latticefall-game',
      orcaPath: '/Users/milankinzy/Documents/latticefall-game',
      orcaHidden: false,
      workspaceIds: [],
      repoName: 'latticefall-game',
      state: 'shelved',
      starred: false,
      localBytes: 0,
      branch: 'dehydrated/main',
      dirty: false,
      githubRepo: 'mikiagent/latticefall-game',
      hasWarningTriangle: true,
    },
  ],
  localProjects: [
    {
      name: 'contextManagement',
      path: '/Users/milankinzy/Documents/contextManagement',
      state: 'local',
      starred: true,
      localBytes: 1_200_000_000,
      branch: 'main',
      dirty: false,
      githubRepo: 'mikiagent/reposhelf',
      orcaProjectId: 'proj-1',
      orcaHidden: false,
    },
  ],
  cloudProjects: [
    {
      name: 'latticefall-game',
      path: '',
      state: 'shelved',
      starred: false,
      localBytes: 0,
      branch: 'dehydrated/main',
      dirty: false,
      githubRepo: 'mikiagent/latticefall-game',
      orcaProjectId: 'proj-2',
      orcaHidden: false,
    },
  ],
  activeJobs: [],
  autoHideShelved: true,
  keepSecretsInFolder: true,
  uiUrl: 'http://127.0.0.1:4747',
};

const emptySnapshot: SnapshotResponse = {
  storage: {
    diskTotalBytes: 1_000_000_000_000,
    diskUsedBytes: 500_000_000_000,
    diskFreeBytes: 500_000_000_000,
    diskUsedPercent: 50,
    totalLocalRepoBytes: 0,
    recoverableBytes: 0,
    localCount: 0,
    dehydratedCount: 0,
    shelvedCount: 0,
    cloudCount: 0,
    warningCount: 0,
    acceleratedBy: 'rust',
    scanDurationMs: 120,
  },
  orcaProjects: [],
  localProjects: [],
  cloudProjects: [],
  activeJobs: [],
  autoHideShelved: true,
  keepSecretsInFolder: true,
  uiUrl: 'http://127.0.0.1:4747',
};

export default defineCheck({
  populated: {
    requests: {
      'reposhelf.snapshot': () => populatedSnapshot,
    },
  },
  empty: {
    requests: {
      'reposhelf.snapshot': () => emptySnapshot,
    },
  },
});
