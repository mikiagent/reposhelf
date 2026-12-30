import {
  Badge,
  Button,
  Callout,
  Card,
  Collapsible,
  EmptyState,
  Heading,
  List,
  ListItem,
  Progress,
  Row,
  Spinner,
  Stack,
  Switch,
  Tab,
  Tabs,
  Text,
  atom,
  plugin,
  read,
  set,
  shell,
} from 'orca';
import type {
  ActionResult,
  ArtifactDiagnosticRow,
  BatchOffloadScope,
  BatchPlanResponse,
  DangerTier,
  JobCompletedEvent,
  OrcaProjectRow,
  ProgressEvent,
  RepoShelfProjectRow,
  SnapshotResponse,
  StartJobResult,
} from './protocol.js';

const snapshotAtom = atom<SnapshotResponse | null>(null);
const loadingAtom = atom<boolean>(false);
const activeJobsAtom = atom<Record<string, ProgressEvent>>({});
const statusBannerAtom = atom<string | null>(null);
const batchPlanAtom = atom<BatchPlanResponse | null>(null);
const activeTabAtom = atom<string>('orca');

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

function stateBadgeTone(state: string): 'neutral' | 'accent' | 'success' | 'warning' | 'danger' {
  switch (state) {
    case 'local':
      return 'success';
    case 'dehydrated':
      return 'accent';
    case 'shelved':
      return 'warning';
    case 'cloud':
      return 'neutral';
    default:
      return 'neutral';
  }
}

function dangerBadgeTone(danger: DangerTier | null | undefined): 'neutral' | 'accent' | 'success' | 'warning' | 'danger' {
  switch (danger) {
    case 'Safe':
      return 'success';
    case 'Low':
      return 'accent';
    case 'Medium':
      return 'warning';
    case 'High':
      return 'danger';
    default:
      return 'neutral';
  }
}

function renderArtifactDiagnosticsBlock(artifacts: ArtifactDiagnosticRow[] | undefined) {
  if (!artifacts || artifacts.length === 0) return null;
  return (
    <Collapsible
      title={`Build-bloat breakdown (${artifacts.length})`}
      description="Plain-English risk tiers, what happens on delete, and rebuild commands"
    >
      <Stack gap="xs">
        {artifacts.map((art, i) => (
          <Stack key={`${art.id}-${art.relPath}-${i}`} gap="xs">
            <Row gap="xs" align="center" wrap>
              <Badge tone={dangerBadgeTone(art.danger)}>{art.danger}</Badge>
              <Text size="sm">
                {art.relPath} ({formatBytes(art.sizeBytes)}) · {art.label}
              </Text>
              {art.heldBack ? <Badge tone="warning">Held back (&lt;7d)</Badge> : null}
            </Row>
            <Text size="sm">
              What it is: {art.whatItIs} Rebuild: {art.rebuildCommand}
            </Text>
            {art.heldBackReason ? <Text size="sm">{art.heldBackReason}</Text> : null}
          </Stack>
        ))}
      </Stack>
    </Collapsible>
  );
}

function hydrateActiveJobs(list: ProgressEvent[] | undefined): void {
  const next: Record<string, ProgressEvent> = {};
  for (const job of list ?? []) {
    if (!job.done) {
      const k = job.targetKey || job.target;
      next[k] = job;
    }
  }
  set(activeJobsAtom, next);
}

async function refreshSnapshot(): Promise<void> {
  set(loadingAtom, true);
  try {
    const snap = (await plugin.request('reposhelf.snapshot', undefined)) as SnapshotResponse;
    set(snapshotAtom, snap);
    hydrateActiveJobs(snap.activeJobs);
  } catch (err) {
    set(statusBannerAtom, err instanceof Error ? err.message : String(err));
  } finally {
    set(loadingAtom, false);
  }
}

async function runSyncAction(key: string, method: string, input: Record<string, unknown>): Promise<void> {
  set(statusBannerAtom, null);
  const prev = read(activeJobsAtom);
  set(activeJobsAtom, {
    ...prev,
    [key]: { operation: 'hide', target: key, targetKey: key, message: 'Working…', percent: 30 },
  });
  try {
    const res = (await plugin.request(method, input)) as ActionResult;
    if (res.snapshot) {
      set(snapshotAtom, res.snapshot);
      hydrateActiveJobs(res.snapshot.activeJobs);
    } else {
      const cur = { ...read(activeJobsAtom) };
      delete cur[key];
      set(activeJobsAtom, cur);
    }
    set(statusBannerAtom, res.message);
  } catch (err) {
    const cur = { ...read(activeJobsAtom) };
    delete cur[key];
    set(activeJobsAtom, cur);
    set(statusBannerAtom, err instanceof Error ? err.message : String(err));
  }
}

async function startJob(
  targetKey: string,
  method: string,
  input: Record<string, unknown>,
  opMeta: { operation: ProgressEvent['operation']; label: string }
): Promise<void> {
  set(statusBannerAtom, null);
  const cur = read(activeJobsAtom);
  set(activeJobsAtom, {
    ...cur,
    [targetKey]: {
      operation: opMeta.operation,
      target: opMeta.label,
      targetKey,
      message: 'Starting…',
      percent: 4,
      done: false,
    },
  });

  try {
    const res = (await plugin.request(method, { ...input, targetKey })) as StartJobResult;
    if (!res.ok) {
      const next = { ...read(activeJobsAtom) };
      delete next[targetKey];
      set(activeJobsAtom, next);
      set(statusBannerAtom, res.message);
    }
  } catch (err) {
    const next = { ...read(activeJobsAtom) };
    delete next[targetKey];
    set(activeJobsAtom, next);
    set(statusBannerAtom, err instanceof Error ? err.message : String(err));
  }
}

async function toggleStarOptimistic(name: string, nextStarred: boolean): Promise<void> {
  const prevSnap = read(snapshotAtom);
  if (prevSnap) {
    set(snapshotAtom, {
      ...prevSnap,
      orcaProjects: prevSnap.orcaProjects.map((op) =>
        op.repoName === name || op.orcaName === name ? { ...op, starred: nextStarred } : op
      ),
      localProjects: prevSnap.localProjects.map((p) =>
        p.name === name ? { ...p, starred: nextStarred } : p
      ),
      cloudProjects: prevSnap.cloudProjects.map((p) =>
        p.name === name ? { ...p, starred: nextStarred } : p
      ),
    });
  }
  try {
    const res = (await plugin.request('reposhelf.star', {
      target: name,
      starred: nextStarred,
    })) as ActionResult;
    if (res.snapshot) {
      set(snapshotAtom, res.snapshot);
    }
  } catch (err) {
    if (prevSnap) set(snapshotAtom, prevSnap);
    set(statusBannerAtom, err instanceof Error ? err.message : String(err));
  }
}

async function loadBatchPlan(scope: BatchOffloadScope): Promise<void> {
  const cur = read(activeJobsAtom);
  set(activeJobsAtom, {
    ...cur,
    'batch-plan': { operation: 'batch', target: 'plan', targetKey: 'batch-plan', message: 'Planning…' },
  });
  try {
    const plan = (await plugin.request('reposhelf.batchPlan', { scope })) as BatchPlanResponse;
    set(batchPlanAtom, plan);
  } catch (err) {
    set(statusBannerAtom, err instanceof Error ? err.message : String(err));
  } finally {
    const next = { ...read(activeJobsAtom) };
    delete next['batch-plan'];
    set(activeJobsAtom, next);
  }
}

let initialized = false;
function ensureInitialized(): void {
  if (initialized) return;
  initialized = true;

  plugin.on('reposhelf.progress', (payload) => {
    const ev = payload as unknown as ProgressEvent;
    const key = ev.targetKey || ev.target;
    const cur = { ...read(activeJobsAtom) };
    if (ev.done) {
      delete cur[key];
    } else {
      cur[key] = ev;
    }
    set(activeJobsAtom, cur);
  });

  plugin.on('reposhelf.completed', (payload) => {
    const ev = payload as unknown as JobCompletedEvent;
    const cur = { ...read(activeJobsAtom) };
    delete cur[ev.targetKey];
    set(activeJobsAtom, cur);
    if (ev.snapshot) {
      set(snapshotAtom, ev.snapshot);
    }
    set(statusBannerAtom, ev.message);
  });

  queueMicrotask(() => {
    void refreshSnapshot();
  });
}

export default function RepoShelfPanel() {
  ensureInitialized();

  const snapshot = read(snapshotAtom);
  const loading = read(loadingAtom);
  const activeJobs = read(activeJobsAtom);
  const statusBanner = read(statusBannerAtom);
  const batchPlan = read(batchPlanAtom);
  const activeTab = read(activeTabAtom);

  if (!snapshot && loading) {
    return (
      <Stack gap="md">
        <Row gap="sm" align="center">
          <Spinner label="Scanning local repositories and GitHub shelf" />
          <Text>Scanning local repositories &amp; GitHub shelf...</Text>
        </Row>
      </Stack>
    );
  }

  if (!snapshot) {
    return (
      <Stack gap="md">
        <EmptyState
          title="RepoShelf unavailable"
          description={statusBanner ?? 'Could not load RepoShelf snapshot.'}
        />
        <Button onPress={() => void refreshSnapshot()}>Retry</Button>
      </Stack>
    );
  }

  const { storage, orcaProjects, localProjects, cloudProjects } = snapshot;
  const activeJobList = Object.values(activeJobs).filter((j) => !j.done && j.targetKey !== 'batch-plan');

  return (
    <Stack gap="md">
      <Card>
        <Stack gap="sm">
          <Row justify="between" align="center">
            <Row gap="sm" align="center">
              <Heading level={3}>RepoShelf</Heading>
              <Badge tone={storage.acceleratedBy === 'rust' ? 'accent' : 'neutral'}>
                {storage.acceleratedBy === 'rust' ? '⚡ Rust' : 'Node'} · {storage.scanDurationMs}ms
              </Badge>
            </Row>
            <Row gap="xs" align="center">
              <Button size="sm" variant="outline" onPress={() => shell.openExternal(snapshot.uiUrl)}>
                Pie Chart UI
              </Button>
              <Button size="sm" variant="outline" disabled={loading} onPress={() => void refreshSnapshot()}>
                {loading ? 'Scanning...' : 'Refresh'}
              </Button>
            </Row>
          </Row>

          <Progress label="Mac SSD usage" labelHidden value={storage.diskUsedPercent} />

          <Row justify="between" align="center" wrap>
            <Text size="sm">
              Mac SSD: {formatBytes(storage.diskUsedBytes)} / {formatBytes(storage.diskTotalBytes)} ({storage.diskUsedPercent}% used · {formatBytes(storage.diskFreeBytes)} free)
            </Text>
            <Text size="sm">
              Repos: {formatBytes(storage.totalLocalRepoBytes)} ({formatBytes(storage.recoverableBytes)} eligible{(storage.heldBackBytes ?? 0) > 0 ? ` · ${formatBytes(storage.heldBackBytes ?? 0)} held back` : ''})
            </Text>
          </Row>

          <Row gap="md" align="center" justify="between" wrap>
            <Row gap="xs" align="center" wrap>
              <Badge tone="success">{storage.localCount} local</Badge>
              <Badge tone="accent">{storage.dehydratedCount} dehydrated</Badge>
              <Badge tone="warning">{storage.shelvedCount} shelved</Badge>
              <Badge tone="neutral">{storage.cloudCount} cloud</Badge>
            </Row>
            <Row gap="md" align="center" wrap>
              <Switch
                label="Trash-first dehydrate"
                checked={snapshot.trashFirstDehydrate}
                onChange={(checked) => {
                  void plugin.request('reposhelf.setTrashFirst', { enabled: checked }).then(() => refreshSnapshot());
                }}
              />
              <Switch
                label="Hold back <7d caches"
                checked={snapshot.respectRecentDays > 0}
                onChange={(checked) => {
                  void plugin.request('reposhelf.setRespectRecent', { enabled: checked }).then(() => refreshSnapshot());
                }}
              />
              <Switch
                label="Keep keys in folder"
                checked={snapshot.keepSecretsInFolder}
                onChange={(checked) => {
                  void plugin.request('reposhelf.setKeepSecrets', { enabled: checked }).then(() => refreshSnapshot());
                }}
              />
              <Switch
                label="Auto-hide shelved"
                checked={snapshot.autoHideShelved}
                onChange={(checked) => {
                  void plugin.request('reposhelf.setAutoHide', { enabled: checked }).then(() => refreshSnapshot());
                }}
              />
            </Row>
          </Row>

          <Text size="sm">
            🔒 Secrets (.env, .p8) stay local on this machine and are never uploaded to GitHub.
          </Text>

          <Text size="sm">
            Dehydrate = Trash-first cache cleanup · Shelve = push WIP to GitHub &amp; free SSD · Wake = restore
          </Text>

          <Collapsible
            title="How Dehydrate, Shelve & Wake work"
            description="What each button changes locally and on GitHub"
          >
            <Stack gap="xs">
              <Text size="sm">
                Dehydrate: Moves verified gitignored build &amp; dependency caches (node_modules, target, .next, Pods, .venv) to OS Trash by default, with 4-tier risk badges and 7-day active cache holdback. Keeps source code, .git, and .env keys intact.
              </Text>
              <Text size="sm">
                Shelve: Pushes code + uncommitted WIP (REPOSHELF_HANDOFF.md) to a private dehydrated/... branch on GitHub, verifies the remote SHA, frees local SSD space, and hides the project in Orca&apos;s sidebar to prevent ⚠️ warnings. Secrets stay local (kept in-folder or Keychain vault, never uploaded).
              </Text>
              <Text size="sm">
                Wake: Restores a shelved or cloud repo from GitHub via partial clone, replays uncommitted WIP, merges your local keys back in, unhides the project in Orca, and opens its workspace.
              </Text>
            </Stack>
          </Collapsible>
        </Stack>
      </Card>

      {storage.warningCount > 0 ? (
        <Callout
          tone="warning"
          title={`${storage.warningCount} Orca project(s) have missing/shelved folders (⚠️)`}
        >
          <Stack gap="xs">
            <Text size="sm">
              Shelved projects appear with a red warning triangle in Orca&apos;s sidebar until hidden. You can wake them anytime from the GitHub Cloud tab.
            </Text>
            <Row gap="xs">
              <Button
                size="sm"
                disabled={Boolean(activeJobs['hide-all'])}
                onPress={() => void runSyncAction('hide-all', 'reposhelf.hideAllShelved', {})}
              >
                {activeJobs['hide-all'] ? 'Hiding…' : 'Hide Shelved in Orca'}
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}

      {activeJobList.map((job, idx) => (
        <Callout
          key={`${job.targetKey ?? job.target}-${idx}`}
          tone={job.error ? 'danger' : 'accent'}
          title={`${job.operation.toUpperCase()}: ${job.target}`}
        >
          <Stack gap="xs">
            <Row gap="xs" align="center">
              <Spinner label="Working" labelHidden />
              <Text size="sm">
                {typeof job.percent === 'number' ? `${job.percent}% · ` : ''}{job.message}
              </Text>
            </Row>
            <Progress label="Operation progress" labelHidden value={job.percent ?? 8} />
          </Stack>
        </Callout>
      ))}

      {statusBanner ? (
        <Callout tone="neutral" title="Status">
          <Text size="sm">{statusBanner}</Text>
        </Callout>
      ) : null}

      <Tabs label="RepoShelf views" value={activeTab} onChange={(v) => set(activeTabAtom, v)}>
        <Tab value="orca" label={`Orca Projects (${orcaProjects.length})`}>
          <List>
            {orcaProjects.map((op: OrcaProjectRow, idx: number) => {
              const job = activeJobs[op.orcaProjectId] ?? activeJobs[op.repoName ?? op.orcaName];
              const isBusy = Boolean(job);
              return (
                <ListItem
                  key={`${op.orcaProjectId}-${idx}`}
                  title={op.orcaName}
                  description={`${op.branch ?? 'no branch'} · ${op.localBytes > 0 ? formatBytes(op.localBytes) : 'not on disk'}${op.githubRepo ? ` · ${op.githubRepo}` : ''}`}
                >
                  <Stack gap="xs">
                    <Row gap="xs" align="center" wrap>
                      {op.hasWarningTriangle ? <Badge tone="danger">⚠️ missing</Badge> : null}
                      {op.orcaHidden ? <Badge tone="neutral">hidden</Badge> : null}
                      <Badge tone={stateBadgeTone(op.state)}>{op.state}</Badge>
                      {op.highestDanger ? (
                        <Badge tone={dangerBadgeTone(op.highestDanger)}>{op.highestDanger}</Badge>
                      ) : null}
                      {(op.heldBackCount ?? 0) > 0 ? (
                        <Badge tone="warning">{op.heldBackCount} held (&lt;7d)</Badge>
                      ) : null}
                      {op.state === 'shelved' || op.state === 'cloud' || op.hasWarningTriangle ? (
                        <Button
                          size="sm"
                          disabled={isBusy}
                          tooltip="Clone from GitHub, replay WIP, restore local keys, unhide in Orca, and open workspace"
                          onPress={() =>
                            void startJob(
                              op.orcaProjectId,
                              'reposhelf.wake',
                              {
                                target: op.repoName ?? op.orcaName,
                                dir: op.orcaPath || undefined,
                                workspaceId: op.workspaceIds[0],
                              },
                              { operation: 'wake', label: op.orcaName }
                            )
                          }
                        >
                          {isBusy ? 'Waking…' : 'Wake'}
                        </Button>
                      ) : (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={isBusy}
                            tooltip="Delete only gitignored caches (node_modules, target, .next). Keeps code, .git, and keys local."
                            onPress={() =>
                              void startJob(
                                op.orcaProjectId,
                                'reposhelf.dehydrate',
                                { target: op.orcaPath || op.orcaName },
                                { operation: 'dehydrate', label: op.orcaName }
                              )
                            }
                          >
                            {isBusy && job?.operation === 'dehydrate' ? 'Dehydrating…' : 'Dehydrate'}
                          </Button>
                          <Button
                            size="sm"
                            disabled={isBusy}
                            tooltip="Push code + dirty WIP to private GitHub, free local SSD space, and hide in Orca (keys stay local)."
                            onPress={() =>
                              void startJob(
                                op.orcaProjectId,
                                'reposhelf.shelve',
                                { target: op.orcaPath || op.orcaName },
                                { operation: 'shelve', label: op.orcaName }
                              )
                            }
                          >
                            {isBusy && job?.operation === 'shelve' ? 'Shelving…' : 'Shelve'}
                          </Button>
                        </>
                      )}
                    </Row>
                    {renderArtifactDiagnosticsBlock(op.artifacts)}
                    {isBusy ? (
                      <Stack gap="xs">
                        <Row gap="xs" align="center">
                          <Spinner label="Working" labelHidden />
                          <Text size="sm">
                            {typeof job?.percent === 'number' ? `${job.percent}% · ` : ''}
                            {job?.message ?? 'Working…'}
                          </Text>
                        </Row>
                        <Progress label="Project progress" labelHidden value={job?.percent ?? 8} />
                      </Stack>
                    ) : null}
                  </Stack>
                </ListItem>
              );
            })}
          </List>
        </Tab>

        <Tab value="local" label={`All Local (${localProjects.length})`}>
          <List>
            {localProjects.map((p: RepoShelfProjectRow, idx: number) => {
              const job = activeJobs[p.name] ?? (p.orcaProjectId ? activeJobs[p.orcaProjectId] : undefined);
              const isBusy = Boolean(job);
              return (
                <ListItem
                  key={`${p.path || p.name}-${idx}`}
                  title={`${p.starred ? '★ ' : ''}${p.name}`}
                  description={`${formatBytes(p.localBytes)} · ${p.branch ?? 'git'}${p.dirty ? ' · dirty' : ''}${p.githubRepo ? ` · ${p.githubRepo}` : ''}`}
                >
                  <Stack gap="xs">
                    <Row gap="xs" align="center" wrap>
                      <Badge tone={stateBadgeTone(p.state)}>{p.state}</Badge>
                      {p.highestDanger ? (
                        <Badge tone={dangerBadgeTone(p.highestDanger)}>{p.highestDanger}</Badge>
                      ) : null}
                      {(p.heldBackCount ?? 0) > 0 ? (
                        <Badge tone="warning">{p.heldBackCount} held (&lt;7d)</Badge>
                      ) : null}
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={isBusy}
                        onPress={() => void toggleStarOptimistic(p.name, !p.starred)}
                      >
                        {p.starred ? 'Unstar' : 'Star'}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={isBusy}
                        tooltip="Delete only gitignored caches (node_modules, target, .next). Keeps code, .git, and keys local."
                        onPress={() =>
                          void startJob(
                            p.name,
                            'reposhelf.dehydrate',
                            { target: p.path || p.name },
                            { operation: 'dehydrate', label: p.name }
                          )
                        }
                      >
                        {isBusy && job?.operation === 'dehydrate' ? 'Dehydrating…' : 'Dehydrate'}
                      </Button>
                      <Button
                        size="sm"
                        disabled={isBusy}
                        tooltip="Push code + dirty WIP to private GitHub and free local SSD space (keys stay local)."
                        onPress={() =>
                          void startJob(
                            p.name,
                            'reposhelf.shelve',
                            { target: p.path || p.name },
                            { operation: 'shelve', label: p.name }
                          )
                        }
                      >
                        {isBusy && job?.operation === 'shelve' ? 'Shelving…' : 'Shelve'}
                      </Button>
                    </Row>
                    {renderArtifactDiagnosticsBlock(p.artifacts)}
                    {isBusy ? (
                      <Stack gap="xs">
                        <Row gap="xs" align="center">
                          <Spinner label="Working" labelHidden />
                          <Text size="sm">
                            {typeof job?.percent === 'number' ? `${job.percent}% · ` : ''}
                            {job?.message ?? 'Working…'}
                          </Text>
                        </Row>
                        <Progress label="Project progress" labelHidden value={job?.percent ?? 8} />
                      </Stack>
                    ) : null}
                  </Stack>
                </ListItem>
              );
            })}
          </List>
        </Tab>

        <Tab value="cloud" label={`GitHub Cloud (${cloudProjects.length})`}>
          <List>
            {cloudProjects.map((p: RepoShelfProjectRow, idx: number) => {
              const job = activeJobs[p.name] ?? (p.orcaProjectId ? activeJobs[p.orcaProjectId] : undefined);
              const isBusy = Boolean(job);
              return (
                <ListItem
                  key={`${p.githubRepo ?? p.name}-${idx}`}
                  title={`${p.starred ? '★ ' : ''}${p.name}`}
                  description={`${p.githubRepo ?? 'GitHub'}${p.branch ? ` · ${p.branch}` : ''}`}
                >
                  <Stack gap="xs">
                    <Row gap="xs" align="center" wrap>
                      <Badge tone={stateBadgeTone(p.state)}>{p.state}</Badge>
                      <Button
                        size="sm"
                        disabled={isBusy}
                        tooltip="Clone from GitHub, replay WIP, restore local keys, unhide in Orca, and open workspace"
                        onPress={() =>
                          void startJob(
                            p.name,
                            'reposhelf.wake',
                            { target: p.githubRepo ?? p.name },
                            { operation: 'wake', label: p.name }
                          )
                        }
                      >
                        {isBusy ? 'Waking…' : 'Download & Wake'}
                      </Button>
                    </Row>
                    {isBusy ? (
                      <Stack gap="xs">
                        <Row gap="xs" align="center">
                          <Spinner label="Working" labelHidden />
                          <Text size="sm">
                            {typeof job?.percent === 'number' ? `${job.percent}% · ` : ''}
                            {job?.message ?? 'Working…'}
                          </Text>
                        </Row>
                        <Progress label="Project progress" labelHidden value={job?.percent ?? 8} />
                      </Stack>
                    ) : null}
                  </Stack>
                </ListItem>
              );
            })}
          </List>
        </Tab>

        <Tab value="batch" label="Batch Offload">
          <Stack gap="md">
            <Row gap="sm" align="center" wrap>
              <Button
                size="sm"
                variant="outline"
                disabled={Boolean(activeJobs['batch-plan'])}
                onPress={() => void loadBatchPlan('non-starred')}
              >
                Preview Non-Starred Offload
              </Button>
              <Button
                size="sm"
                disabled={Boolean(activeJobs['batch-exec'])}
                onPress={() =>
                  void startJob(
                    'batch-exec',
                    'reposhelf.batchExecute',
                    { scope: 'non-starred' },
                    { operation: 'batch', label: 'non-starred' }
                  )
                }
              >
                {activeJobs['batch-exec'] ? 'Offloading…' : 'Offload All Non-Starred to Private GitHub'}
              </Button>
            </Row>

            {batchPlan ? (
              <Card>
                <Stack gap="xs">
                  <Heading level={4}>
                    Batch Plan ({batchPlan.scope}): {formatBytes(batchPlan.totalBytesToFree)} recoverable
                  </Heading>
                  <List>
                    {batchPlan.items.map((item, idx) => (
                      <ListItem
                        key={`${item.path || item.name}-${idx}`}
                        title={item.name}
                        description={`${formatBytes(item.localBytes)}${item.requiresCreateRepo ? ' · will create private repo' : ''}${item.reason ? ` · ${item.reason}` : ''}`}
                      >
                        <Badge tone={item.action === 'shelve' ? 'accent' : 'warning'}>
                          {item.action}
                        </Badge>
                      </ListItem>
                    ))}
                  </List>
                </Stack>
              </Card>
            ) : (
              <Text size="sm">
                Click &quot;Preview Non-Starred Offload&quot; to inspect which local projects will be pushed to private GitHub repos and deleted locally.
              </Text>
            )}
          </Stack>
        </Tab>
      </Tabs>
    </Stack>
  );
}
