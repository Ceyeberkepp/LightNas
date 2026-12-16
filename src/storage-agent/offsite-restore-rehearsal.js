import { datasetName, snapshotName } from './datasets.js';

const verifiedGuid = value => typeof value === 'string' && /^[0-9]{1,20}$/.test(value);
const notRun = reason => ({ state: 'rehearsal-blocked', reason, restoreExecuted: false });

function identity(preview) {
  if (preview?.state !== 'preview-only' || preview.restoreExecuted !== false ||
      !verifiedGuid(preview.source?.guid) || !verifiedGuid(preview.destination?.parentGuid) ||
      typeof preview.source?.recoveryBinding !== 'string' || !/^[a-f0-9]{64}$/.test(preview.source.recoveryBinding) ||
      preview.destination.mode !== 'new-unmounted-dataset' || preview.destination.existing !== false) return null;
  let snapshot, dataset, parent;
  try {
    snapshot = snapshotName(preview.source.snapshot);
    dataset = datasetName(preview.destination.name);
    parent = datasetName(preview.destination.parent);
  } catch { return null; }
  if (!dataset.startsWith(parent + '/') || dataset.slice(parent.length + 1).includes('/')) return null;
  return Object.freeze({ snapshot, guid: preview.source.guid, recoveryBinding: preview.source.recoveryBinding,
    dataset, parent, parentGuid: preview.destination.parentGuid });
}

function samePoint(a, b) {
  return b !== null && Object.keys(a).every(key => a[key] === b[key]);
}

// This is an unwired rehearsal contract: all IO is injected and test adapters
// must use disposable fixtures. No real storage transport is supplied here.
export async function rehearseOffsiteRestore(preview, { confirmed, refreshPreview, transferFixture, inspectFixture }) {
  if (confirmed !== true) return notRun('confirmation-required');
  const approved = identity(preview);
  if (!approved) return notRun('invalid-preview');
  let current;
  try { current = identity(await refreshPreview()); }
  catch { return notRun('recheck-unavailable'); }
  if (!samePoint(approved, current)) return notRun('recovery-point-or-destination-changed');
  // Confirmed point is normalized and frozen; fixture cannot reinterpret
  // command options, local paths or user-provided arguments.
  let received;
  try {
    await transferFixture(approved);
    received = await inspectFixture(approved);
  } catch {
    return { state: 'rehearsal-failed', reason: 'fixture-transfer-or-inspection-failed', restoreExecuted: false };
  }
  const expectedSnapshot = approved.dataset + '@' + approved.snapshot.split('@')[1];
  if (received?.dataset !== approved.dataset || received.parentGuid !== approved.parentGuid ||
      received.snapshot !== expectedSnapshot || received.snapshotGuid !== approved.guid ||
      received.mounted !== false || received.receiveResumeToken !== null) {
    return { state: 'rehearsal-failed', reason: 'fixture-receive-not-verified', restoreExecuted: false };
  }
  return { state: 'rehearsal-passed', expectedSnapshot, snapshotGuid: approved.guid, restoreExecuted: false };
}
