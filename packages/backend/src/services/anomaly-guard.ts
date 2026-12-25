export interface ProjectCountEntry {
  projectKey: string;
  issuesCount: number;
  attachmentsCount?: number;
}

export interface SnapshotMetricsInput {
  issuesCount: number;
  attachmentsCount: number;
  projects?: ProjectCountEntry[];
}

export interface AnomalyDropDetail {
  scope: 'total_issues' | 'total_attachments' | 'project_issues' | 'project_attachments';
  projectKey?: string;
  previousCount: number;
  currentCount: number;
  dropCount: number;
  dropPct: number;
  thresholdPct: number;
}

export interface AnomalyEvaluationResult {
  triggered: boolean;
  severity: 'none' | 'high';
  message: string;
  thresholdPct: number;
  drops: AnomalyDropDetail[];
}

function roundPct(value: number): number {
  return Math.round(value * 100) / 100;
}

function checkDrop(
  scope: AnomalyDropDetail['scope'],
  previousCount: number,
  currentCount: number,
  thresholdPct: number,
  projectKey?: string
): AnomalyDropDetail | null {
  if (previousCount <= 0) {
    return null;
  }
  const dropCount = previousCount - currentCount;
  if (dropCount <= 0) {
    return null;
  }
  const dropPct = (dropCount / previousCount) * 100;
  if (dropPct > thresholdPct) {
    return {
      scope,
      ...(projectKey ? { projectKey } : {}),
      previousCount,
      currentCount,
      dropCount,
      dropPct: roundPct(dropPct),
      thresholdPct
    };
  }
  return null;
}

/**
 * Mass-Deletion / Anomaly Guard ("Ransomware & Bad-Script Radar").
 * Compares the current snapshot counts against the previous completed run.
 * If any tracked metric drops strictly more than thresholdPct (default 5%),
 * triggers a high-severity alert without exposing any issue payload or PII.
 */
export function evaluateAnomalyGuard(
  previous: SnapshotMetricsInput | null | undefined,
  current: SnapshotMetricsInput,
  thresholdPct = 5
): AnomalyEvaluationResult {
  const safeThreshold = Number.isFinite(thresholdPct) && thresholdPct >= 0 ? thresholdPct : 5;

  if (!previous) {
    return {
      triggered: false,
      severity: 'none',
      message: 'Baseline snapshot established; no prior completed run to compare against.',
      thresholdPct: safeThreshold,
      drops: []
    };
  }

  const drops: AnomalyDropDetail[] = [];

  const totalIssueDrop = checkDrop(
    'total_issues',
    previous.issuesCount,
    current.issuesCount,
    safeThreshold
  );
  if (totalIssueDrop) {
    drops.push(totalIssueDrop);
  }

  const totalAttachmentDrop = checkDrop(
    'total_attachments',
    previous.attachmentsCount,
    current.attachmentsCount,
    safeThreshold
  );
  if (totalAttachmentDrop) {
    drops.push(totalAttachmentDrop);
  }

  if (previous.projects && previous.projects.length > 0 && current.projects) {
    const currentByKey = new Map<string, ProjectCountEntry>();
    for (const entry of current.projects) {
      currentByKey.set(entry.projectKey, entry);
    }

    for (const prevProj of previous.projects) {
      const currProj = currentByKey.get(prevProj.projectKey);
      const currIssues = currProj?.issuesCount ?? 0;
      const projIssueDrop = checkDrop(
        'project_issues',
        prevProj.issuesCount,
        currIssues,
        safeThreshold,
        prevProj.projectKey
      );
      if (projIssueDrop) {
        drops.push(projIssueDrop);
      }

      if (typeof prevProj.attachmentsCount === 'number') {
        const currAttachments = currProj?.attachmentsCount ?? 0;
        const projAttachmentDrop = checkDrop(
          'project_attachments',
          prevProj.attachmentsCount,
          currAttachments,
          safeThreshold,
          prevProj.projectKey
        );
        if (projAttachmentDrop) {
          drops.push(projAttachmentDrop);
        }
      }
    }
  }

  if (drops.length === 0) {
    return {
      triggered: false,
      severity: 'none',
      message: `No unexpected drop detected (threshold ${safeThreshold}%).`,
      thresholdPct: safeThreshold,
      drops: []
    };
  }

  const summaryParts = drops.slice(0, 4).map((drop) => {
    const label = drop.projectKey
      ? `${drop.projectKey} ${drop.scope.replace('project_', '')}`
      : drop.scope.replace('total_', 'total ');
    return `${label} dropped ${drop.dropPct}% (${drop.previousCount} -> ${drop.currentCount})`;
  });

  const extra = drops.length > 4 ? ` (+${drops.length - 4} more)` : '';

  return {
    triggered: true,
    severity: 'high',
    message: `Anomaly Guard triggered (>${safeThreshold}% threshold): ${summaryParts.join('; ')}${extra}.`,
    thresholdPct: safeThreshold,
    drops
  };
}
