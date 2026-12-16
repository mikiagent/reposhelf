import {
  Badge,
  Button,
  Callout,
  Card,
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
  on,
  plugin,
  read,
  set,
  shell,
} from 'orca';
import type {
  ActionResult,
  BatchOffloadScope,
  BatchPlanResponse,
  OrcaProjectRow,
  ProgressEvent,
  RepoShelfProjectRow,
  SnapshotResponse,
} from './protocol.js';

const snapshotAtom = atom<SnapshotResponse | null>(null);
const loadingAtom = atom<boolean>(false);
const busyTargetAtom = atom<string | null>(null);
const progressAtom = atom<ProgressEvent | null>(null);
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

async function refreshSnapshot(): Promise<void> {
  set(loadingAtom, true);
  try {
    const snap = (await plugin.request('reposhelf.snapshot', undefined)) as SnapshotResponse;
    set(snapshotAtom, snap);
  } catch (err) {
    set(statusBannerAtom, err instanceof Error ? err.message : String(err));
  } finally {
    set(loadingAtom, false);
  }
}

async function runAction(
  target: string,
  method: string,
  input: Record<string, unknown>,
  opMeta?: { operation: ProgressEvent['operation']; label: string }
): Promise<void> {
  set(busyTargetAtom, target);
  set(statusBannerAtom, null);
  if (opMeta) {
    set(progressAtom, {
      operation: opMeta.operation,
      target: opMeta.label,
      message: 'Starting…',
      percent: 4,
      done: false,
    });
  }
  try {
    const res = (await plugin.request(method, input)) as ActionResult;
    if (res.snapshot) {
      set(snapshotAtom, res.snapshot);
    }
    set(statusBannerAtom, res.message);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    set(statusBannerAtom, msg);
    if (opMeta) {
      set(progressAtom, {
        operation: opMeta.operation,
        target: opMeta.label,
        message: msg,
        error: msg,
        done: true,
      });
    }
  } finally {
    set(busyTargetAtom, null);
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
  set(busyTargetAtom, 'batch-plan');
  try {
    const plan = (await plugin.request('reposhelf.batchPlan', { scope })) as BatchPlanResponse;
    set(batchPlanAtom, plan);
  } catch (err) {
    set(statusBannerAtom, err instanceof Error ? err.message : String(err));
  } finally {
    set(busyTargetAtom, null);
  }
}

let initialized = false;
function ensureInitialized(): void {
  if (initialized) return;
  initialized = true;
  on('reposhelf.progress', (payload) => {
    set(progressAtom, payload as ProgressEvent);
  });
  queueMicrotask(() => {
    void refreshSnapshot();
  });
}

export default function RepoShelfPanel() {
  ensureInitialized();

  const snapshot = read(snapshotAtom);
  const loading = read(loadingAtom);
  const busyTarget = read(busyTargetAtom);
  const progress = read(progressAtom);
  const statusBanner = read(statusBannerAtom);
  const batchPlan = read(batchPlanAtom);
  const activeTab = read(activeTabAtom);

  if (!snapshot && loading) {
    return (
      <Stack gap="md">
        <Row gap="sm" align="center">
          <Spinner label="Scanning local repositories and GitHub shelf" labelHidden />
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
              Repos: {formatBytes(storage.totalLocalRepoBytes)} ({formatBytes(storage.recoverableBytes)} artifacts)
            </Text>
          </Row>

          <Row gap="md" align="center" justify="between" wrap>
            <Row gap="xs" align="center" wrap>
              <Badge tone="success">{storage.localCount} local</Badge>
              <Badge tone="accent">{storage.dehydratedCount} dehydrated</Badge>
              <Badge tone="warning">{storage.shelvedCount} shelved</Badge>
              <Badge tone="neutral">{storage.cloudCount} cloud</Badge>
            </Row>
            <Switch
              label="Auto-hide shelved"
              checked={snapshot.autoHideShelved}
              onChange={(checked) => {
                void plugin.request('reposhelf.setAutoHide', { enabled: checked }).then(() => refreshSnapshot());
              }}
            />
          </Row>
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
                disabled={busyTarget === 'hide-all'}
                onPress={() => void runAction('hide-all', 'reposhelf.hideAllShelved', {})}
              >
                Hide Shelved in Orca
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}

      {progress && !progress.done ? (
        <Callout tone={progress.error ? 'danger' : 'accent'} title={`${progress.operation.toUpperCase()}: ${progress.target}`}>
          <Stack gap="xs">
            <Row gap="xs" align="center">
              <Spinner label="Working" labelHidden />
              <Text size="sm">
                {typeof progress.percent === 'number' ? `${progress.percent}% · ` : ''}{progress.message}
              </Text>
            </Row>
            <Progress label="Operation progress" labelHidden value={progress.percent ?? 8} />
          </Stack>
        </Callout>
      ) : null}

      {statusBanner ? (
        <Callout tone="neutral" title="Status">
          <Text size="sm">{statusBanner}</Text>
        </Callout>
      ) : null}

      <Tabs label="RepoShelf views" value={activeTab} onChange={(v) => set(activeTabAtom, v)}>
        <Tab value="orca" label={`Orca Projects (${orcaProjects.length})`}>
          <List>
            {orcaProjects.map((op: OrcaProjectRow, idx: number) => {
              const isBusy = busyTarget === op.orcaProjectId;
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
                      {op.state === 'shelved' || op.state === 'cloud' || op.hasWarningTriangle ? (
                        <Button
                          size="sm"
                          disabled={isBusy}
                          onPress={() =>
                            void runAction(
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
                            onPress={() =>
                              void runAction(
                                op.orcaProjectId,
                                'reposhelf.dehydrate',
                                { target: op.orcaPath || op.orcaName },
                                { operation: 'dehydrate', label: op.orcaName }
                              )
                            }
                          >
                            {isBusy && progress?.operation === 'dehydrate' ? 'Dehydrating…' : 'Dehydrate'}
                          </Button>
                          <Button
                            size="sm"
                            disabled={isBusy}
                            onPress={() =>
                              void runAction(
                                op.orcaProjectId,
                                'reposhelf.shelve',
                                { target: op.orcaPath || op.orcaName },
                                { operation: 'shelve', label: op.orcaName }
                              )
                            }
                          >
                            {isBusy && progress?.operation === 'shelve' ? 'Shelving…' : 'Shelve'}
                          </Button>
                        </>
                      )}
                    </Row>
                    {isBusy ? (
                      <Stack gap="xs">
                        <Row gap="xs" align="center">
                          <Spinner label="Working" labelHidden />
                          <Text size="sm">
                            {typeof progress?.percent === 'number' ? `${progress.percent}% · ` : ''}
                            {progress?.message ?? 'Working…'}
                          </Text>
                        </Row>
                        <Progress label="Project progress" labelHidden value={progress?.percent ?? 8} />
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
              const isBusy = busyTarget === p.name;
              return (
                <ListItem
                  key={`${p.path || p.name}-${idx}`}
                  title={`${p.starred ? '★ ' : ''}${p.name}`}
                  description={`${formatBytes(p.localBytes)} · ${p.branch ?? 'git'}${p.dirty ? ' · dirty' : ''}${p.githubRepo ? ` · ${p.githubRepo}` : ''}`}
                >
                  <Stack gap="xs">
                    <Row gap="xs" align="center" wrap>
                      <Badge tone={stateBadgeTone(p.state)}>{p.state}</Badge>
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
                        onPress={() =>
                          void runAction(
                            p.name,
                            'reposhelf.dehydrate',
                            { target: p.path || p.name },
                            { operation: 'dehydrate', label: p.name }
                          )
                        }
                      >
                        {isBusy && progress?.operation === 'dehydrate' ? 'Dehydrating…' : 'Dehydrate'}
                      </Button>
                      <Button
                        size="sm"
                        disabled={isBusy}
                        onPress={() =>
                          void runAction(
                            p.name,
                            'reposhelf.shelve',
                            { target: p.path || p.name },
                            { operation: 'shelve', label: p.name }
                          )
                        }
                      >
                        {isBusy && progress?.operation === 'shelve' ? 'Shelving…' : 'Shelve'}
                      </Button>
                    </Row>
                    {isBusy ? (
                      <Stack gap="xs">
                        <Row gap="xs" align="center">
                          <Spinner label="Working" labelHidden />
                          <Text size="sm">
                            {typeof progress?.percent === 'number' ? `${progress.percent}% · ` : ''}
                            {progress?.message ?? 'Working…'}
                          </Text>
                        </Row>
                        <Progress label="Project progress" labelHidden value={progress?.percent ?? 8} />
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
              const isBusy = busyTarget === p.name;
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
                        onPress={() =>
                          void runAction(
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
                            {typeof progress?.percent === 'number' ? `${progress.percent}% · ` : ''}
                            {progress?.message ?? 'Working…'}
                          </Text>
                        </Row>
                        <Progress label="Project progress" labelHidden value={progress?.percent ?? 8} />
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
                disabled={busyTarget === 'batch-plan'}
                onPress={() => void loadBatchPlan('non-starred')}
              >
                Preview Non-Starred Offload
              </Button>
              <Button
                size="sm"
                disabled={busyTarget === 'batch-exec'}
                onPress={() =>
                  void runAction(
                    'batch-exec',
                    'reposhelf.batchExecute',
                    { scope: 'non-starred' },
                    { operation: 'batch', label: 'non-starred' }
                  )
                }
              >
                {busyTarget === 'batch-exec' ? 'Offloading…' : 'Offload All Non-Starred to Private GitHub'}
              </Button>
            </Row>

            {batchPlan ? (
              <Card>
                <Stack gap="xs">
                  <Heading level={4}>
                    Batch Plan ({batchPlan.scope}) — {formatBytes(batchPlan.totalBytesToFree)} recoverable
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
