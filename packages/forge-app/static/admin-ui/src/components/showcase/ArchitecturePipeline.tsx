import React, { useRef, useState } from 'react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { useGSAP } from '@gsap/react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Check,
  Cloud,
  Copy,
  Database,
  HardDrive,
  Server,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { VAULT_EASE } from './shared';

gsap.registerPlugin(ScrollTrigger, useGSAP);

interface PipelineStep {
  num: string;
  title: string;
  badge: string;
  description: string;
  specs: string[];
  icon: React.FC<{ size?: number; strokeWidth?: number }>;
  detailTitle: string;
  detailGuarantee: string;
  detailPayload: string;
}

const PIPELINE_STEPS: PipelineStep[] = [
  {
    num: '01',
    title: 'Jira Cloud REST API v3',
    badge: 'Enhanced JQL',
    description:
      'Enumerates issue IDs via POST /rest/api/3/search/jql with bounded project queries and nextPageToken pagination, then fetches full payloads in parallel 100-issue bulkfetch batches.',
    specs: ['maxResults: 5000', 'bulkfetch: 100 IDs', 'Zero deprecated /search'],
    icon: Cloud,
    detailTitle: 'Stage 01 · Two-stage Jira v3 fetch',
    detailGuarantee: '100% 2026 API compliant — zero /rest/api/3/search or startAt offset calls.',
    detailPayload: `POST /rest/api/3/search/jql
{
  "jql": "project = CORE ORDER BY updated ASC",
  "maxResults": 5000,
  "fields": ["id"],
  "nextPageToken": "eyJsYXN0SWQiOiIxMDQ5MiJ9"
}
# -> Fan-out POST /rest/api/3/issue/bulkfetch (100 IDs/batch)`,
  },
  {
    num: '02',
    title: 'VaultS3 Streaming Worker',
    badge: 'In-memory only',
    description:
      'Compresses issues, comments, worklogs, and attachment streams directly in memory using a content-addressed SHA-256 transform. Nothing touches worker disk or object storage.',
    specs: ['blobs/sha256/<ab>/<hash>', 'FIT JWT verified', 'Zero disk persistence'],
    icon: Server,
    detailTitle: 'Stage 02 · Ephemeral stream transform',
    detailGuarantee: 'Worker memory drops immediately after S3 stream flush; zero temp files.',
    detailPayload: `FIT JWT verified via Atlassian JWKS (cloudId scoped)
stream -> gzip(issues.jsonl) -> s3:PutObject
attachment -> sha256(bytes) -> HEAD blobs/sha256/e3/e3b0c4...
# Cache hit: skipped (0 bytes re-uploaded)`,
  },
  {
    num: '03',
    title: 'Customer BYO Storage',
    badge: 'No DeleteObject',
    description:
      'Streams directly into your AWS S3 bucket via STS AssumeRole + ExternalId (or Cloudflare R2 / Azure Blob). VaultS3 intentionally omits s3:DeleteObject from every IAM policy.',
    specs: ['sts:AssumeRole', 'AES-256 + Versioning', 'Portable JSONL + README'],
    icon: HardDrive,
    detailTitle: 'Stage 03 · Customer-owned S3 vault',
    detailGuarantee: 'Encrypted at rest, versioned, and readable without VaultS3 installed.',
    detailPayload: `s3://acme-jira-backups-prod/vaults3-jira/
  ├── blobs/sha256/e3/e3b0c44298fc...
  └── snapshots/2026-12-25T02-00-00Z_run_.../
      ├── manifest.json  (SHA-256 verified)
      ├── issues.jsonl.gz
      └── README.txt     (exit-ready schema)`,
  },
  {
    num: '04',
    title: 'Metadata Control Plane',
    badge: 'Hashes only',
    description:
      'PostgreSQL persists only tenant config, run status, counts, Anomaly Guard baselines, audit logs, and the manifest SHA-256 hash. Zero issue text or PII ever enters our database.',
    specs: ['manifestSha256', 'Audit log scoped by cloudId', 'SOC 2 PDF export'],
    icon: Database,
    detailTitle: 'Stage 04 · Zero-PII metadata row',
    detailGuarantee: 'Even a full DB dump reveals zero summaries, comments, emails, or attachments.',
    detailPayload: `{
  "cloudId": "8a42d10e-7b9c-4f21-a3d5-...",
  "status": "completed",
  "issuesCount": 11842,
  "attachmentsDedupedCount": 18412,
  "manifestSha256": "e3b0c44298fc1c149afbf4c8996fb9...",
  "payloadStoredInDb": null
}`,
  },
];

const CLOUDFORMATION_SNIPPET = `VaultS3BackupPolicy:
  Type: AWS::IAM::ManagedPolicy
  Properties:
    PolicyDocument:
      Version: "2012-10-17"
      Statement:
        - Sid: WriteAndVerifySnapshotsOnly
          Effect: Allow
          Action:
            - s3:PutObject
            - s3:GetObject
            - s3:ListBucket
            - s3:GetBucketVersioning
            - s3:GetEncryptionConfiguration
          Resource:
            - !Sub "arn:aws:s3:::\${BucketName}"
            - !Sub "arn:aws:s3:::\${BucketName}/vaults3-jira/*"
        # Explicitly omitted: s3:DeleteObject, s3:DeleteObjectVersion`;

const TERRAFORM_SNIPPET = `data "aws_iam_policy_document" "vaults3_least_privilege" {
  statement {
    sid    = "WriteAndVerifySnapshotsOnly"
    effect = "Allow"
    actions = [
      "s3:PutObject",
      "s3:GetObject",
      "s3:ListBucket",
      "s3:GetBucketVersioning",
      "s3:GetEncryptionConfiguration",
    ]
    resources = [
      aws_s3_bucket.jira_backups.arn,
      "\${aws_s3_bucket.jira_backups.arn}/vaults3-jira/*",
    ]
  }
  # Explicitly omitted: s3:DeleteObject, s3:DeleteObjectVersion
}`;

function renderSyntaxLine(line: string): React.ReactNode {
  const trimmed = line.trimStart();
  if (trimmed.startsWith('#')) {
    return <span className="vs3-tok-comment">{line}</span>;
  }

  // Highlight IAM key/value structure cleanly with emerald/amber/slate tokens
  const keyValMatch = line.match(/^(\s*)([A-Za-z0-9_"-]+)(\s*[:=]\s*)(.+)$/);
  if (keyValMatch) {
    const [, indent, key, sep, val] = keyValMatch;
    const isStringOrArn = /["']|arn:|!Sub|\$\{/.test(val);
    return (
      <>
        {indent}
        <span className="vs3-tok-key">{key}</span>
        <span className="vs3-tok-punct">{sep}</span>
        <span className={isStringOrArn ? 'vs3-tok-val' : 'vs3-tok-plain'}>{val}</span>
      </>
    );
  }

  if (/s3:[A-Za-z]+/.test(line)) {
    return <span className="vs3-tok-action">{line}</span>;
  }
  if (/arn:|!Sub|\$\{/.test(line)) {
    return <span className="vs3-tok-val">{line}</span>;
  }
  return line;
}

export const ArchitecturePipeline: React.FC = () => {
  const sectionRef = useRef<HTMLElement>(null);
  const railFillRef = useRef<HTMLDivElement>(null);
  const [activeStep, setActiveStep] = useState(0);
  const [iamTab, setIamTab] = useState<'cfn' | 'tf'>('cfn');
  const [copied, setCopied] = useState(false);

  useGSAP(
    () => {
      if (!sectionRef.current || !railFillRef.current) return;

      const railEl = railFillRef.current;
      const trackEl = sectionRef.current.querySelector('.vs3-pipeline-track');
      if (!trackEl) return;

      const mm = gsap.matchMedia();

      mm.add('(prefers-reduced-motion: reduce)', () => {
        gsap.set(railEl, { scaleY: 1 });
      });

      mm.add('(prefers-reduced-motion: no-preference) and (min-width: 1024px)', () => {
        gsap.fromTo(
          railEl,
          { scaleY: 0 },
          {
            scaleY: 1,
            ease: 'none',
            scrollTrigger: {
              trigger: trackEl,
              start: 'top 68%',
              end: 'bottom 42%',
              scrub: 0.45,
              invalidateOnRefresh: true,
              onUpdate: (self) => {
                const next = Math.min(
                  PIPELINE_STEPS.length - 1,
                  Math.floor(self.progress * PIPELINE_STEPS.length)
                );
                setActiveStep((prev) => (prev === next ? prev : next));
              },
            },
          }
        );
      });

      mm.add('(prefers-reduced-motion: no-preference) and (max-width: 1023px)', () => {
        gsap.fromTo(
          railEl,
          { scaleY: 0 },
          {
            scaleY: 1,
            ease: 'none',
            scrollTrigger: {
              trigger: trackEl,
              start: 'top 78%',
              end: 'bottom 55%',
              scrub: 0.4,
              invalidateOnRefresh: true,
            },
          }
        );
      });

      return () => mm.revert();
    },
    { scope: sectionRef }
  );

  const selectedStage = PIPELINE_STEPS[activeStep];
  const activeSnippet = iamTab === 'cfn' ? CLOUDFORMATION_SNIPPET : TERRAFORM_SNIPPET;

  const handleCopy = () => {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(activeSnippet).catch(() => {
        // Ignore clipboard errors in sandboxed contexts
      });
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <section id="pipeline" ref={sectionRef} className="vs3-section">
      <div className="vs3-container">
        <div className="vs3-section-head">
          <span className="vs3-section-kicker">
            <span className="vs3-dot" aria-hidden="true" />
            <span>Zero-custody data flow</span>
          </span>
          <h2 className="vs3-section-title">
            Your issues never rest on our servers.
          </h2>
          <p className="vs3-section-sub">
            Select any stage to inspect its exact wire payload and security guarantee. Even if
            VaultS3 is compromised or uninstalled, your archives stay private, immutable, and
            readable in plain JSONL.
          </p>
        </div>

        <div className="vs3-pipeline-shell">
          <div className="vs3-pipeline-track" role="group" aria-label="VaultS3 data flow steps">
            <div className="vs3-pipeline-rail" aria-hidden="true">
              <div ref={railFillRef} className="vs3-pipeline-rail-fill" />
            </div>

            {PIPELINE_STEPS.map((step, idx) => {
              const Icon = step.icon;
              const isActive = idx === activeStep;
              return (
                <button
                  key={step.num}
                  type="button"
                  className={`vs3-step-card ${isActive ? 'is-active' : ''}`}
                  onClick={() => setActiveStep(idx)}
                  aria-pressed={isActive}
                >
                  <span className="vs3-step-node" aria-hidden="true">
                    {step.num}
                  </span>
                  <div className="vs3-step-top">
                    <div className="vs3-step-title-wrap">
                      <span className="vs3-step-icon">
                        <Icon size={15} strokeWidth={1.5} />
                      </span>
                      <h3 className="vs3-step-title">{step.title}</h3>
                    </div>
                    <span className="vs3-step-badge">{step.badge}</span>
                  </div>
                  <p className="vs3-step-desc">{step.description}</p>
                  <div className="vs3-step-spec">
                    {step.specs.map((spec, sIdx) => (
                      <React.Fragment key={spec}>
                        {sIdx > 0 && <span aria-hidden="true">·</span>}
                        <span>{spec}</span>
                      </React.Fragment>
                    ))}
                  </div>
                </button>
              );
            })}
          </div>

          <div className="vs3-pipeline-right">
            {/* Interactive Stage Payload / Guarantee Card */}
            <div className="vs3-stage-detail" aria-live="polite">
              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={selectedStage.num}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.2, ease: VAULT_EASE }}
                >
                  <div className="vs3-stage-detail-head">
                    <span className="vs3-stage-detail-title">{selectedStage.detailTitle}</span>
                    <span className="vs3-stage-detail-pill">Step {selectedStage.num} / 04</span>
                  </div>
                  <pre className="vs3-stage-payload">
                    <code>
                      {selectedStage.detailPayload.split('\n').map((line, i) => (
                        <React.Fragment key={i}>
                          {line.trimStart().startsWith('#') ? (
                            <span className="vs3-tok-comment">{line}</span>
                          ) : (
                            line
                          )}
                          {'\n'}
                        </React.Fragment>
                      ))}
                    </code>
                  </pre>
                  <div className="vs3-stage-detail-foot">
                    <ShieldCheck size={13} strokeWidth={1.5} style={{ color: 'var(--sc-accent)', flexShrink: 0 }} />
                    <span>{selectedStage.detailGuarantee}</span>
                  </div>
                </motion.div>
              </AnimatePresence>
            </div>

            {/* IAM Policy Inspector Panel */}
            <div id="security" className="vs3-iam-panel" style={{ scrollMarginTop: 84 }}>
              <div className="vs3-iam-header">
                <div className="vs3-tab-group" role="tablist" aria-label="IAM template format">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={iamTab === 'cfn'}
                    className={`vs3-tab-btn ${iamTab === 'cfn' ? 'is-active' : ''}`}
                    onClick={() => setIamTab('cfn')}
                  >
                    {iamTab === 'cfn' && (
                      <motion.span
                        layoutId="vs3-iam-tab-bg"
                        className="vs3-tab-indicator"
                        transition={{ duration: 0.22, ease: VAULT_EASE }}
                      />
                    )}
                    <span style={{ position: 'relative', zIndex: 1 }}>CloudFormation</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={iamTab === 'tf'}
                    className={`vs3-tab-btn ${iamTab === 'tf' ? 'is-active' : ''}`}
                    onClick={() => setIamTab('tf')}
                  >
                    {iamTab === 'tf' && (
                      <motion.span
                        layoutId="vs3-iam-tab-bg"
                        className="vs3-tab-indicator"
                        transition={{ duration: 0.22, ease: VAULT_EASE }}
                      />
                    )}
                    <span style={{ position: 'relative', zIndex: 1 }}>Terraform</span>
                  </button>
                </div>

                <button
                  type="button"
                  className="vs3-btn vs3-btn--ghost vs3-copy-btn"
                  onClick={handleCopy}
                >
                  <AnimatePresence mode="wait" initial={false}>
                    {copied ? (
                      <motion.span
                        key="copied"
                        className="vs3-copy-inner"
                        initial={{ opacity: 0, scale: 0.9 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0, scale: 0.9 }}
                        transition={{ duration: 0.14 }}
                        style={{ color: 'var(--sc-accent)' }}
                      >
                        <Check size={13} strokeWidth={1.75} />
                        <span>Copied</span>
                      </motion.span>
                    ) : (
                      <motion.span
                        key="copy"
                        className="vs3-copy-inner"
                        initial={{ opacity: 0, scale: 0.9 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0, scale: 0.9 }}
                        transition={{ duration: 0.14 }}
                      >
                        <Copy size={13} strokeWidth={1.5} />
                        <span>Copy policy</span>
                      </motion.span>
                    )}
                  </AnimatePresence>
                </button>
              </div>

              <div className="vs3-iam-code-wrap" data-lenis-prevent>
                <div className="vs3-iam-code">
                  {activeSnippet.split('\n').map((line, i) => {
                    const isOmitted = line.includes('s3:DeleteObject');
                    return (
                      <div
                        key={i}
                        className={`vs3-code-row ${isOmitted ? 'is-omitted' : ''}`}
                      >
                        <span className="vs3-code-ln" aria-hidden="true">
                          {i + 1}
                        </span>
                        <span className="vs3-code-text">
                          {isOmitted ? line : renderSyntaxLine(line)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="vs3-iam-callout">
                <ShieldAlert size={14} strokeWidth={1.5} style={{ flexShrink: 0 }} />
                <span>
                  <strong>s3:DeleteObject</strong> and <strong>s3:DeleteObjectVersion</strong> are
                  intentionally omitted — VaultS3 cannot delete your backups even if compromised.
                </span>
              </div>

              <div className="vs3-iam-footer">
                <span className="vs3-guarantee-pill">
                  <ShieldCheck size={14} strokeWidth={1.5} />
                  <span>Least-privilege write &amp; verify only</span>
                </span>
                <span className="vs3-mono" style={{ fontSize: 11.5, color: 'var(--sc-text-muted)' }}>
                  ExternalId enforced
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
