import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Check,
  CheckCircle2,
  Cloud,
  Copy,
  ExternalLink,
  Lock,
  Play,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import type {
  OnboardingLinksDto,
  StorageConnectionDto,
  StorageProvider,
  StorageVerificationResult,
} from '../types';
import { FadeRise, SectionHeader, VAULT_EASE } from './MotionPrimitives';

interface SetupWizardProps {
  onboarding: OnboardingLinksDto | null;
  connection: StorageConnectionDto | null;
  onConnect: (payload: {
    provider: StorageProvider;
    bucketName: string;
    region?: string;
    prefix: string;
    awsRoleArn?: string;
    r2AccountId?: string;
    r2AccessKeyId?: string;
    r2SecretAccessKey?: string;
    azureAccountName?: string;
    azureContainerName?: string;
    azureSasToken?: string;
  }) => Promise<StorageConnectionDto>;
  onVerify: () => Promise<StorageVerificationResult>;
  onRunFirstBackup: () => Promise<void>;
}

const PROVIDERS: Array<{ id: StorageProvider; name: string; badge: string; desc: string }> = [
  {
    id: 'aws_s3',
    name: 'AWS S3',
    badge: 'Recommended',
    desc: 'Cross-account IAM Role with STS AssumeRole & ExternalId. Zero static keys.',
  },
  {
    id: 'cloudflare_r2',
    name: 'Cloudflare R2',
    badge: 'Zero egress',
    desc: 'S3-compatible bucket with AES-256-GCM encrypted scoped token.',
  },
  {
    id: 'azure_blob',
    name: 'Azure Blob',
    badge: 'Enterprise',
    desc: 'Dedicated container with scoped read/write SAS token (no delete).',
  },
];

function renderTintedTerraform(snippet: string): React.ReactNode {
  return snippet.split('\n').map((line, i) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('#')) {
      return (
        <div key={i} className="syn-cmt">
          {line || ' '}
        </div>
      );
    }
    const blockMatch = line.match(/^(\s*)(module|output|resource|variable)\b(.*)$/);
    if (blockMatch) {
      return (
        <div key={i}>
          {blockMatch[1]}
          <span className="syn-kw">{blockMatch[2]}</span>
          <span className="syn-str">{blockMatch[3]}</span>
        </div>
      );
    }
    const kvMatch = line.match(/^(\s*)([a-z0-9_]+)(\s*=\s*)(.*)$/);
    if (kvMatch) {
      return (
        <div key={i}>
          {kvMatch[1]}
          <span className="syn-key">{kvMatch[2]}</span>
          {kvMatch[3]}
          <span className={kvMatch[4].startsWith('"') ? 'syn-str' : ''}>{kvMatch[4]}</span>
        </div>
      );
    }
    return <div key={i}>{line || ' '}</div>;
  });
}

export const SetupWizard: React.FC<SetupWizardProps> = ({
  onboarding,
  connection,
  onConnect,
  onVerify,
  onRunFirstBackup,
}) => {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [provider, setProvider] = useState<StorageProvider>(connection?.provider ?? 'aws_s3');
  const [bucketName, setBucketName] = useState(connection?.bucketName ?? 'acme-jira-backups-prod');
  const [region, setRegion] = useState(connection?.region ?? 'us-east-1');
  const [prefix, setPrefix] = useState(connection?.prefix ?? 'vaults3-jira/');
  const [roleArn, setRoleArn] = useState(
    connection?.awsRoleArn ?? 'arn:aws:iam::482910384712:role/VaultS3-JiraBackupRole-prod'
  );
  const [r2AccountId, setR2AccountId] = useState('');
  const [r2AccessKeyId, setR2AccessKeyId] = useState('');
  const [r2SecretAccessKey, setR2SecretAccessKey] = useState('');
  const [azureAccountName, setAzureAccountName] = useState('');
  const [azureContainerName, setAzureContainerName] = useState('jira-backups');
  const [azureSasToken, setAzureSasToken] = useState('');

  const [verifying, setVerifying] = useState(false);
  const [verification, setVerification] = useState<StorageVerificationResult | null>(
    connection?.lastVerifiedAt
      ? {
          encryptionVerified: connection.encryptionVerified,
          versioningVerified: connection.versioningVerified,
          writeVerified: connection.writeVerified ?? true,
          noDeleteConfirmed: connection.noDeleteConfirmed ?? true,
          checkedAt: connection.lastVerifiedAt,
        }
      : null
  );
  const [error, setError] = useState<string | null>(null);
  const [backingUp, setBackingUp] = useState(false);
  const [copiedTf, setCopiedTf] = useState(false);

  useEffect(() => {
    if (connection) {
      setProvider(connection.provider);
      setBucketName(connection.bucketName);
      setRegion(connection.region ?? 'us-east-1');
      setPrefix(connection.prefix);
      if (connection.awsRoleArn) setRoleArn(connection.awsRoleArn);
    }
  }, [connection]);

  const handleCopy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      if (label === 'Terraform') {
        setCopiedTf(true);
        setTimeout(() => setCopiedTf(false), 1800);
      }
      toast.success(`${label} copied`);
    } catch {
      toast.error('Clipboard unavailable');
    }
  };

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setVerifying(true);
    try {
      await onConnect({
        provider,
        bucketName,
        region,
        prefix,
        awsRoleArn: provider === 'aws_s3' ? roleArn : undefined,
        r2AccountId: provider === 'cloudflare_r2' ? r2AccountId : undefined,
        r2AccessKeyId: provider === 'cloudflare_r2' ? r2AccessKeyId : undefined,
        r2SecretAccessKey: provider === 'cloudflare_r2' ? r2SecretAccessKey : undefined,
        azureAccountName: provider === 'azure_blob' ? azureAccountName : undefined,
        azureContainerName: provider === 'azure_blob' ? azureContainerName : undefined,
        azureSasToken: provider === 'azure_blob' ? azureSasToken : undefined,
      });
      const result = await onVerify();
      setVerification(result);
      if (result.error) {
        setError(result.error);
        toast.error(result.error);
      } else {
        toast.success('Bucket verified: encryption, versioning, write, and no-delete IAM confirmed');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Verification failed.';
      setError(msg);
      toast.error(msg);
    } finally {
      setVerifying(false);
    }
  };

  const allChecksPassed = Boolean(
    verification &&
      verification.encryptionVerified &&
      verification.versioningVerified &&
      verification.writeVerified &&
      verification.noDeleteConfirmed
  );

  const handleFirstBackup = async () => {
    setBackingUp(true);
    try {
      await onRunFirstBackup();
    } finally {
      setBackingUp(false);
    }
  };

  const progressPct = step === 1 ? 33.3 : step === 2 ? 66.6 : 100;

  return (
    <div className="stack">
      <SectionHeader
        title="Storage setup"
        subtitle="Connect your own encrypted bucket in under 3 minutes. Root AWS keys and delete permissions are never requested."
        actions={
          connection?.lastVerifiedAt ? (
            <span className="badge badge-accent">
              <Check size={12} strokeWidth={2} />
              Connected · {connection.bucketName}
            </span>
          ) : undefined
        }
      />

      {/* Stepper with animated progress rail */}
      <div className="stepper-wrap">
        <div className="stepper-rail" aria-hidden="true">
          <motion.div
            className="stepper-rail-fill"
            initial={false}
            animate={{ width: `${progressPct}%` }}
            transition={{ duration: 0.32, ease: VAULT_EASE }}
          />
        </div>
        <div className="stepper" role="tablist" aria-label="Onboarding steps">
          {[
            { num: 1 as const, label: 'Provision bucket & role', done: step > 1 },
            { num: 2 as const, label: 'Verify safeguards', done: allChecksPassed && step !== 2 },
            { num: 3 as const, label: 'Run first backup', done: false },
          ].map((s) => (
            <button
              key={s.num}
              type="button"
              className={`step-pill ${step === s.num ? 'active' : s.done ? 'done' : ''}`}
              onClick={() => setStep(s.num)}
            >
              <span className="step-num">{s.done ? <Check size={11} strokeWidth={2.2} /> : s.num}</span>
              {s.label}
            </button>
          ))}
        </div>
      </div>

      {/* Provider Selector */}
      <FadeRise className="card card-pad">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 12,
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <span className="field-label">Storage provider</span>
          <div className="tab-bar" role="tablist" aria-label="Switch storage provider">
            {PROVIDERS.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`tab-btn ${provider === p.id ? 'active' : ''}`}
                onClick={() => setProvider(p.id)}
              >
                {provider === p.id && (
                  <motion.span
                    layoutId="provider-tab-pill"
                    className="tab-btn-bg"
                    transition={{ duration: 0.22, ease: VAULT_EASE }}
                  />
                )}
                <span className="tab-btn-label">{p.name}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="provider-grid">
          {PROVIDERS.map((p) => (
            <button
              key={p.id}
              type="button"
              className={`provider-card ${provider === p.id ? 'selected' : ''}`}
              onClick={() => setProvider(p.id)}
            >
              <div className="provider-card-head">
                <span>{p.name}</span>
                <span className={`badge ${p.id === 'aws_s3' ? 'badge-accent' : 'badge-neutral'}`}>
                  {p.badge}
                </span>
              </div>
              <p className="provider-card-desc">{p.desc}</p>
            </button>
          ))}
        </div>
      </FadeRise>

      <AnimatePresence mode="wait">
        {step === 1 && (
          <motion.div
            key="step-1"
            className="card"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.24, ease: VAULT_EASE }}
          >
            <div className="card-header">
              <div>
                <h2 className="card-title">Step 1 — Provision least-privilege storage</h2>
                <p className="card-desc">
                  {provider === 'aws_s3'
                    ? 'Launch the CloudFormation stack in 1 click or copy the Terraform module below.'
                    : provider === 'cloudflare_r2'
                      ? 'Create an R2 bucket and an Object Read & Write API token without delete scope.'
                      : 'Create an Azure Blob container with soft-delete enabled and a scoped SAS token.'}
                </p>
              </div>
            </div>

            <div className="card-pad stack">
              <div className="banner banner-accent">
                <ShieldCheck size={17} strokeWidth={1.6} className="banner-icon" />
                <div className="banner-body">
                  <div className="banner-title">Zero-delete security guarantee</div>
                  <p className="banner-text">
                    The IAM policy omits <code className="mono">s3:DeleteObject</code> by design. Even if VaultS3 were compromised, historical snapshots cannot be wiped. Retention is governed strictly by your own bucket lifecycle rules.
                  </p>
                </div>
              </div>

              {provider === 'aws_s3' ? (
                <>
                  <div className="form-grid">
                    <div className="field">
                      <span className="field-label">Tenant ExternalId</span>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <input
                          className="input mono"
                          readOnly
                          value={onboarding?.externalId ?? 'vs3_loading...'}
                        />
                        <button
                          type="button"
                          className="btn-icon"
                          onClick={() => handleCopy(onboarding?.externalId ?? '', 'ExternalId')}
                          aria-label="Copy ExternalId"
                        >
                          <Copy size={14} strokeWidth={1.5} />
                        </button>
                      </div>
                      <span className="field-hint">Prevents confused-deputy attacks during STS AssumeRole.</span>
                    </div>

                    <div className="field">
                      <span className="field-label">VaultS3 AWS Account ID</span>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <input
                          className="input mono"
                          readOnly
                          value={onboarding?.vaultS3AwsAccountId ?? '719283746510'}
                        />
                        <button
                          type="button"
                          className="btn-icon"
                          onClick={() => handleCopy(onboarding?.vaultS3AwsAccountId ?? '', 'AWS Account ID')}
                          aria-label="Copy AWS Account ID"
                        >
                          <Copy size={14} strokeWidth={1.5} />
                        </button>
                      </div>
                      <span className="field-hint">Trusted principal gated by your ExternalId condition.</span>
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                    <a
                      href={onboarding?.cloudFormationLaunchUrl ?? '#'}
                      target="_blank"
                      rel="noreferrer"
                      className="btn btn-primary btn-lg"
                    >
                      <Cloud size={15} strokeWidth={1.6} />
                      Launch CloudFormation stack
                      <ExternalLink size={14} strokeWidth={1.5} />
                    </a>
                    <button type="button" className="btn btn-secondary btn-lg" onClick={() => setStep(2)}>
                      Continue to verification
                    </button>
                  </div>

                  <div className="code-block">
                    <div className="code-head">
                      <span className="mono">terraform/main.tf</span>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => handleCopy(onboarding?.terraformSnippet ?? '', 'Terraform')}
                      >
                        {copiedTf ? <Check size={13} strokeWidth={1.8} /> : <Copy size={13} strokeWidth={1.5} />}
                        {copiedTf ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                    <pre>
                      {onboarding?.terraformSnippet
                        ? renderTintedTerraform(onboarding.terraformSnippet)
                        : '# Loading Terraform module…'}
                    </pre>
                  </div>
                </>
              ) : (
                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <button type="button" className="btn btn-primary" onClick={() => setStep(2)}>
                    Continue to credentials
                  </button>
                </div>
              )}
            </div>
          </motion.div>
        )}

        {step === 2 && (
          <motion.div
            key="step-2"
            className="card"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.24, ease: VAULT_EASE }}
          >
            <div className="card-header">
              <div>
                <h2 className="card-title">Step 2 — Verify bucket safeguards</h2>
                <p className="card-desc">
                  Live checks for encryption, versioning, write access, and no-delete IAM enforcement.
                </p>
              </div>
            </div>
            <form className="card-pad stack" onSubmit={handleVerify}>
              {error && (
                <div className="banner banner-danger">
                  <Lock size={16} strokeWidth={1.6} className="banner-icon" />
                  <div className="banner-body">
                    <div className="banner-title">Verification failed</div>
                    <p className="banner-text">{error}</p>
                  </div>
                </div>
              )}

              <div className="form-grid">
                {provider === 'aws_s3' && (
                  <div className="field full">
                    <label className="field-label" htmlFor="role-arn">IAM Role ARN</label>
                    <input
                      id="role-arn"
                      className="input mono"
                      required
                      value={roleArn}
                      onChange={(e) => setRoleArn(e.target.value)}
                      placeholder="arn:aws:iam::123456789012:role/VaultS3-JiraBackupRole-prod"
                    />
                    <span className="field-hint">Copy RoleArn from CloudFormation Outputs. Root keys are rejected.</span>
                  </div>
                )}

                <div className="field">
                  <label className="field-label" htmlFor="bucket-name">
                    {provider === 'azure_blob' ? 'Container name' : 'Bucket name'}
                  </label>
                  <input
                    id="bucket-name"
                    className="input mono"
                    required
                    value={provider === 'azure_blob' ? azureContainerName : bucketName}
                    onChange={(e) =>
                      provider === 'azure_blob'
                        ? setAzureContainerName(e.target.value)
                        : setBucketName(e.target.value)
                    }
                  />
                </div>

                <div className="field">
                  <label className="field-label" htmlFor="region">Region</label>
                  <input
                    id="region"
                    className="input mono"
                    value={region}
                    onChange={(e) => setRegion(e.target.value)}
                    placeholder={provider === 'cloudflare_r2' ? 'auto' : 'us-east-1'}
                  />
                </div>

                <div className="field full">
                  <label className="field-label" htmlFor="prefix">Object prefix</label>
                  <input
                    id="prefix"
                    className="input mono"
                    value={prefix}
                    onChange={(e) => setPrefix(e.target.value)}
                  />
                </div>

                {provider === 'cloudflare_r2' && (
                  <>
                    <div className="field">
                      <label className="field-label" htmlFor="r2-acct">Cloudflare Account ID</label>
                      <input
                        id="r2-acct"
                        className="input mono"
                        required
                        value={r2AccountId}
                        onChange={(e) => setR2AccountId(e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label className="field-label" htmlFor="r2-key">R2 Access Key ID</label>
                      <input
                        id="r2-key"
                        className="input mono"
                        required
                        value={r2AccessKeyId}
                        onChange={(e) => setR2AccessKeyId(e.target.value)}
                      />
                    </div>
                    <div className="field full">
                      <label className="field-label" htmlFor="r2-secret">R2 Secret Access Key</label>
                      <input
                        id="r2-secret"
                        type="password"
                        className="input mono"
                        required
                        value={r2SecretAccessKey}
                        onChange={(e) => setR2SecretAccessKey(e.target.value)}
                      />
                    </div>
                  </>
                )}

                {provider === 'azure_blob' && (
                  <>
                    <div className="field">
                      <label className="field-label" htmlFor="az-acct">Storage account name</label>
                      <input
                        id="az-acct"
                        className="input mono"
                        required
                        value={azureAccountName}
                        onChange={(e) => setAzureAccountName(e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label className="field-label" htmlFor="az-sas">Scoped SAS token (no delete)</label>
                      <input
                        id="az-sas"
                        type="password"
                        className="input mono"
                        required
                        value={azureSasToken}
                        onChange={(e) => setAzureSasToken(e.target.value)}
                      />
                    </div>
                  </>
                )}
              </div>

              <div className="verify-grid">
                {[
                  { label: 'Server-side encryption', sub: 'AES-256 / SSE-KMS active', ok: verification?.encryptionVerified },
                  { label: 'Object versioning', sub: 'Immutable version history enabled', ok: verification?.versioningVerified },
                  { label: 'Write access', sub: 'STS canary PutObject + HeadObject', ok: verification?.writeVerified },
                  { label: 'No-delete IAM', sub: 'Confirmed s3:DeleteObject omitted', ok: verification?.noDeleteConfirmed },
                ].map((chk, i) => (
                  <motion.div
                    key={chk.label}
                    className={`verify-item ${verification ? (chk.ok ? 'ok' : 'fail') : ''}`}
                    initial={false}
                    animate={{ scale: verification?.checkedAt ? [0.985, 1] : 1 }}
                    transition={{ duration: 0.24, delay: i * 0.05, ease: VAULT_EASE }}
                  >
                    {verification ? (
                      chk.ok ? (
                        <CheckCircle2 size={17} strokeWidth={1.7} style={{ flexShrink: 0, marginTop: 1 }} />
                      ) : (
                        <XCircle size={17} strokeWidth={1.7} style={{ flexShrink: 0, marginTop: 1 }} />
                      )
                    ) : (
                      <CheckCircle2 size={17} strokeWidth={1.4} style={{ flexShrink: 0, marginTop: 1 }} />
                    )}
                    <div>
                      <div className="verify-title">{chk.label}</div>
                      <div className="verify-sub">{chk.sub}</div>
                    </div>
                  </motion.div>
                ))}
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                <button type="button" className="btn btn-ghost" onClick={() => setStep(1)}>
                  Back to step 1
                </button>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button type="submit" className="btn btn-primary btn-touch" disabled={verifying}>
                    <ShieldCheck size={15} strokeWidth={1.6} />
                    {verifying ? 'Verifying…' : 'Verify connection'}
                  </button>
                  {allChecksPassed && (
                    <button type="button" className="btn btn-secondary btn-touch" onClick={() => setStep(3)}>
                      Continue
                    </button>
                  )}
                </div>
              </div>
            </form>
          </motion.div>
        )}

        {step === 3 && (
          <motion.div
            key="step-3"
            className="card"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.24, ease: VAULT_EASE }}
          >
            <div className="card-header">
              <div>
                <h2 className="card-title">Step 3 — Run your first backup</h2>
                <p className="card-desc">
                  Streams Jira Cloud REST API v3 records directly through memory into your bucket.
                </p>
              </div>
            </div>
            <div className="card-pad stack">
              <div className="banner banner-accent">
                <CheckCircle2 size={17} strokeWidth={1.6} className="banner-icon" />
                <div className="banner-body">
                  <div className="banner-title">Safeguards verified</div>
                  <p className="banner-text mono">
                    {bucketName} · {prefix} · zero payload custody
                  </p>
                </div>
              </div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-primary btn-lg"
                  onClick={handleFirstBackup}
                  disabled={backingUp}
                >
                  <Play size={15} strokeWidth={1.6} />
                  {backingUp ? 'Running snapshot…' : 'Run first backup'}
                </button>
                <button type="button" className="btn btn-secondary btn-lg" onClick={() => setStep(2)}>
                  Edit connection
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
