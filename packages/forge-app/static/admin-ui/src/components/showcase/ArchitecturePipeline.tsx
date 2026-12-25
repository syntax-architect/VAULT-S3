import React, { useRef, useState } from 'react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { useGSAP } from '@gsap/react';
import { motion } from 'motion/react';
import {
  Check,
  Cloud,
  Copy,
  Database,
  HardDrive,
  Server,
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
  },
  {
    num: '02',
    title: 'VaultS3 Streaming Worker',
    badge: 'In-memory only',
    description:
      'Compresses issues, comments, worklogs, and attachment streams directly in memory using a content-addressed SHA-256 transform. Nothing touches worker disk or object storage.',
    specs: ['blobs/sha256/<ab>/<hash>', 'FIT JWT verified', 'Zero disk persistence'],
    icon: Server,
  },
  {
    num: '03',
    title: 'Customer BYO Storage',
    badge: 'No DeleteObject',
    description:
      'Streams directly into your AWS S3 bucket via STS AssumeRole + ExternalId (or Cloudflare R2 / Azure Blob). VaultS3 intentionally omits s3:DeleteObject from every IAM policy.',
    specs: ['sts:AssumeRole', 'AES-256 + Versioning', 'Portable JSONL + README'],
    icon: HardDrive,
  },
  {
    num: '04',
    title: 'Metadata Control Plane',
    badge: 'Hashes only',
    description:
      'PostgreSQL persists only tenant config, run status, counts, Anomaly Guard baselines, audit logs, and the manifest SHA-256 hash. Zero issue text or PII ever enters our database.',
    specs: ['manifestSha256', 'Audit log scoped by cloudId', 'SOC 2 PDF export'],
    icon: Database,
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

      mm.add('(min-width: 1024px)', () => {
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
                const next = Math.min(PIPELINE_STEPS.length - 1, Math.floor(self.progress * PIPELINE_STEPS.length));
                setActiveStep((prev) => (prev === next ? prev : next));
              },
            },
          }
        );
      });

      mm.add('(max-width: 1023px)', () => {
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

  const renderHighlightedLines = (raw: string) =>
    raw.split('\n').map((line, i) => {
      const isOmitted = line.includes('s3:DeleteObject');
      const isComment = line.trimStart().startsWith('#');
      const isAction = line.includes('s3:') && !isOmitted;

      if (isOmitted) {
        return (
          <span key={i} className="vs3-code-omitted">
            {line}
          </span>
        );
      }
      if (isComment) {
        return (
          <span key={i} className="vs3-code-comment">
            {line}
            {'\n'}
          </span>
        );
      }
      if (isAction) {
        return (
          <span key={i} className="vs3-code-key">
            {line}
            {'\n'}
          </span>
        );
      }
      return (
        <React.Fragment key={i}>
          {line}
          {'\n'}
        </React.Fragment>
      );
    });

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
            Every snapshot streams straight from Jira Cloud REST API v3 into your own cloud bucket.
            Even if VaultS3 is compromised or uninstalled, your archives stay private, immutable,
            and readable in plain JSONL.
          </p>
        </div>

        <div className="vs3-pipeline-shell">
          <div className="vs3-pipeline-track" role="list" aria-label="VaultS3 data flow steps">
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
                  role="listitem"
                  className={`vs3-step-card ${isActive ? 'is-active' : ''}`}
                  onClick={() => setActiveStep(idx)}
                  aria-current={isActive ? 'step' : undefined}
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
                className="vs3-btn vs3-btn--ghost"
                style={{ height: 30, padding: '0 10px', fontSize: 12.5 }}
                onClick={handleCopy}
              >
                {copied ? (
                  <>
                    <Check size={13} strokeWidth={1.75} style={{ color: 'var(--sc-accent)' }} />
                    <span style={{ color: 'var(--sc-accent)' }}>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy size={13} strokeWidth={1.5} />
                    <span>Copy policy</span>
                  </>
                )}
              </button>
            </div>

            <pre className="vs3-iam-code">
              <code>{renderHighlightedLines(activeSnippet)}</code>
            </pre>

            <div className="vs3-iam-footer">
              <span className="vs3-guarantee-pill">
                <ShieldCheck size={14} strokeWidth={1.5} />
                <span>s3:DeleteObject intentionally absent</span>
              </span>
              <span className="vs3-mono" style={{ fontSize: 11.5, color: 'var(--sc-text-muted)' }}>
                Cross-account ExternalId enforced
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
