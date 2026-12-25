export type LegalDocKey = 'privacy' | 'terms' | 'dpa' | 'security' | 'cookies';

export interface LegalTable {
  headers: string[];
  rows: string[][];
}

export interface LegalSection {
  id: string;
  heading: string;
  paragraphs?: string[];
  bullets?: string[];
  table?: LegalTable;
  callout?: string;
}

export interface LegalDocument {
  key: LegalDocKey;
  shortLabel: string;
  title: string;
  subtitle: string;
  effectiveDate: string;
  lastUpdated: string;
  summary: string;
  contactEmail: string;
  sections: LegalSection[];
}

export const LEGAL_DOC_ORDER: LegalDocKey[] = [
  'privacy',
  'terms',
  'dpa',
  'security',
  'cookies',
];

export const LEGAL_DOCS: Record<LegalDocKey, LegalDocument> = {
  privacy: {
    key: 'privacy',
    shortLabel: 'Privacy Policy',
    title: 'Privacy Policy',
    subtitle: 'How VaultS3 handles operational metadata, Clerk B2B accounts, and your privacy rights.',
    effectiveDate: 'December 25, 2026',
    lastUpdated: 'December 25, 2026',
    summary:
      'Zero Customer Data Custody: your Jira issues, comments, worklogs, changelogs, and attachments stream directly through memory into your own AWS S3, Cloudflare R2, or Azure Blob Storage bucket. We never store, sell, rent, advertise against, or train AI models on your Jira content.',
    contactEmail: 'privacy@vaults3.app',
    sections: [
      {
        id: 'scope-roles',
        heading: '1. Scope & Roles',
        paragraphs: [
          'This Privacy Policy explains how VaultS3 collects, uses, stores, protects, and deletes personal data when you visit our showcase website, install our Atlassian Marketplace app, or use our B2B web console and APIs (collectively, the "Services").',
        ],
        bullets: [
          'Customer Jira Data: VaultS3 acts solely as a transient processor streaming data directly into storage you own and control. Your organization remains the Data Controller / Business.',
          'Account, Auth & Billing Metadata: VaultS3 acts as a Data Controller for administrative account metadata, B2B organization memberships, session metadata, and support communications.',
        ],
      },
      {
        id: 'data-collected',
        heading: '2. Information We Collect & Process',
        paragraphs: [
          'To operate the Services with zero customer data custody, our Supabase PostgreSQL database stores only minimal operational metadata and B2B access records:',
        ],
        table: {
          headers: ['Category', 'Stored Data', 'Notes'],
          rows: [
            [
              'Tenant Metadata',
              'Atlassian cloudId, site URL, Clerk org ID, plan tier, licensed user count',
              'Used strictly for tenant isolation and licensing',
            ],
            [
              'Storage Config',
              'Provider (S3 / R2 / Azure), bucket, region, prefix, AWS Role ARN, unique ExternalId, verification flags',
              'R2/Azure secrets encrypted with AES-256-GCM; never static AWS keys',
            ],
            [
              'Backup & Restore Metadata',
              'Schedules, timestamps, statuses, aggregate counts, manifest keys, SHA-256 hashes, cursor IDs',
              'Zero issue bodies, comments, worklogs, or attachments',
            ],
            [
              'B2B Auth & Sessions (Clerk)',
              'Clerk user ID, email, display name, RBAC role, status, session status, truncated User-Agent, keyed HMAC-SHA256 IP hash',
              'Raw IP addresses and raw JWTs are never persisted',
            ],
            [
              'Alerts & Audit Logs',
              'AES-256-GCM encrypted Slack/Teams/Email/Webhook target; append-only action/resource audit records',
              'Database triggers prevent updating or deleting audit logs',
            ],
          ],
        },
        callout:
          'We strictly do NOT store Jira issue summaries, descriptions, comments, worklogs, attachments, payment card numbers, advertising IDs, or raw cloud/OAuth/JWT secrets.',
      },
      {
        id: 'legal-bases',
        heading: '3. Legal Bases for Processing (GDPR / UK GDPR)',
        bullets: [
          'Performance of a Contract (Art. 6(1)(b)): Running scheduled/manual backups, dry-run diffs, restores, alert delivery, and B2B access controls requested by your organization.',
          'Legitimate Interests (Art. 6(1)(f)): Security monitoring, instant session revocation, rate limiting, fraud/abuse prevention, and immutable audit logging.',
          'Legal Obligation (Art. 6(1)(c)): Complying with tax, regulatory, or lawful disclosure obligations.',
          'Consent (Art. 6(1)(a)): Where explicitly requested for optional communications.',
        ],
      },
      {
        id: 'how-we-use',
        heading: '4. How We Use Information',
        bullets: [
          'Authenticate authorized B2B users via Clerk Organizations or Atlassian Forge FIT tokens and enforce least-privilege RBAC.',
          'Stream scheduled and on-demand Jira Cloud backups directly to your designated storage bucket.',
          'Verify bucket encryption, versioning, and no-delete IAM posture.',
          'Detect mass-deletion anomalies and deliver alerts to channels you configure.',
          'Generate SOC 2 / ISO 27001 backup verification PDFs containing operational metadata and SHA-256 hashes.',
          'Revoke compromised or offboarded sessions immediately before JWT expiration.',
        ],
      },
      {
        id: 'subprocessors-transfers',
        heading: '5. Sub-Processors & International Transfers',
        paragraphs: [
          'VaultS3 uses a minimal set of vetted infrastructure providers listed in our Data Processing Addendum (Annex III): Atlassian Forge, Clerk, Supabase (PostgreSQL), and Fly.io (compute and Redis). No Jira backup payload is stored by any sub-processor outside your own selected bucket.',
          'For international transfers outside the EEA, UK, or Switzerland, we rely on EU Standard Contractual Clauses (SCCs), the UK International Data Transfer Addendum (IDTA), and applicable adequacy/DPF frameworks maintained by our sub-processors.',
        ],
      },
      {
        id: 'security',
        heading: '6. Security Measures',
        bullets: [
          'TLS 1.2+ encryption in transit across all APIs, webhooks, and database connections (sslmode=require).',
          'AES-256-GCM authenticated encryption (12-byte IV, 16-byte auth tag) for stored integration credentials and alert targets.',
          'Forced PostgreSQL Row-Level Security (RLS) on every Supabase table, zero privileges for anon/authenticated/PUBLIC roles, and PostgREST Data API disabled.',
          'Asymmetric JWKS JWT verification (RS256 / ES256), constant-time Svix HMAC webhook verification with 5-minute replay window, and instant server-side session revocation.',
        ],
      },
      {
        id: 'retention',
        heading: '7. Data Retention & Deletion',
        table: {
          headers: ['Data Category', 'Retention', 'Deletion Behavior'],
          rows: [
            ['Jira Backups & Blobs', 'Controlled by your bucket lifecycle rules', 'Uninstalling VaultS3 never deletes your backups'],
            ['Tenant & Storage Metadata', 'Active installation / subscription', 'Deleted within 30 days of uninstall or written request'],
            ['Members & Sessions', 'Duration of account + up to 90 days for revoked sessions', 'Purged on org deletion or verified DSAR request'],
            ['Security Audit Logs', 'Up to 12 months (or as legally required)', 'Automated expiry / verified legal purge'],
            ['Webhook Replay Ledger', 'Up to 30 days', 'Automated purge'],
          ],
        },
      },
      {
        id: 'privacy-rights',
        heading: '8. Your Privacy Rights (GDPR, CCPA/CPRA, DPDP)',
        paragraphs: [
          'Depending on your jurisdiction (EU GDPR, UK GDPR, California CCPA/CPRA, India DPDP Act 2023, or similar laws), you may request access, rectification, erasure, restriction, objection, portability, withdrawal of consent, or lodge a complaint with your supervisory authority.',
          'Send privacy or data-deletion requests to privacy@vaults3.app with your organization name and Atlassian cloudId or Clerk org ID. We verify identity and respond within 30 days.',
        ],
      },
      {
        id: 'children-changes',
        heading: '9. Children’s Privacy & Updates',
        paragraphs: [
          'VaultS3 is a B2B enterprise product not directed to individuals under 16. We do not knowingly collect children’s data.',
          'We notify organization owners at least 15 days before material updates to this Privacy Policy take effect. Contact privacy@vaults3.app or legal@vaults3.app for questions.',
        ],
      },
    ],
  },

  terms: {
    key: 'terms',
    shortLabel: 'Terms & Conditions',
    title: 'Terms & Conditions',
    subtitle: 'Binding B2B Terms of Service governing access to VaultS3 and Atlassian Marketplace installations.',
    effectiveDate: 'December 25, 2026',
    lastUpdated: 'December 25, 2026',
    summary:
      'You retain 100% ownership of your Jira data and backup bucket. VaultS3 provides zero-custody backup orchestration, anomaly detection, dry-run-first restore, and B2B access controls. Always review Dry-Run Diff Previews before executing restores.',
    contactEmail: 'legal@vaults3.app',
    sections: [
      {
        id: 'acceptance',
        heading: '1. Acceptance & Authority',
        paragraphs: [
          'By installing VaultS3 from the Atlassian Marketplace, creating or joining a Clerk B2B organization, or calling our APIs, you represent that you have authority to bind your organization and are using the Services strictly for business purposes.',
          'If you license VaultS3 via the Atlassian Marketplace, Atlassian’s Marketplace Terms of Use apply and govern solely to the extent of any direct conflict regarding Marketplace billing and licensing.',
        ],
      },
      {
        id: 'services',
        heading: '2. Description of Services',
        bullets: [
          'Automated and manual streaming Jira Cloud backups directly to Customer-owned AWS S3, Cloudflare R2, or Azure Blob Storage.',
          'SHA-256 content-addressed attachment deduplication and streaming integrity verification.',
          'Mass-Deletion Anomaly Guard alerts and SOC 2 / ISO 27001 backup verification PDFs.',
          'Dry-Run-First granular restore (single issue, JQL batch, or full project).',
          'Snapshot browsing, drift comparison, offline export helpers, and Clerk B2B RBAC / session revocation.',
        ],
      },
      {
        id: 'customer-responsibilities',
        heading: '3. Customer Responsibilities & BYO-S3 Storage',
        bullets: [
          'Provisioning & Fees: You maintain your AWS, Cloudflare, or Azure account and pay cloud storage, egress, and API fees directly.',
          'IAM Posture: You remain responsible for maintaining least-privilege IAM policies (withholding s3:DeleteObject where supported), encryption, versioning, and public access blocks.',
          'Retention & Legal Holds: You control bucket lifecycle rules, Object Lock/WORM policies, and regulatory retention.',
          'Restore Approval: You must review every Dry-Run Diff Preview before confirming live Jira Cloud writes.',
          'User Access: Assign appropriate RBAC roles (owner, admin, operator, viewer) and promptly suspend offboarded users.',
        ],
      },
      {
        id: 'ip',
        heading: '4. License Grant & Intellectual Property',
        paragraphs: [
          'Subject to payment of applicable fees and compliance with these Terms, VaultS3 grants a limited, non-exclusive, non-transferable, revocable license to use the Services for internal business operations during your subscription.',
          'VaultS3 retains all rights in its software, UI, documentation, and trademarks. You retain 100% ownership of all Jira content, snapshots, attachments, manifests, and compliance PDFs.',
        ],
      },
      {
        id: 'acceptable-use',
        heading: '5. Acceptable Use',
        bullets: [
          'No reverse engineering, decompiling, or attempting to extract source code or keys.',
          'No unauthorized security probing, tenant-isolation bypass, rate-limit evasion, or SSRF attacks.',
          'No malware, unlawful content, spam, or abuse of outbound alert webhooks.',
          'No reselling, sublicensing, or circumventing Atlassian Marketplace licensing tiers.',
        ],
      },
      {
        id: 'billing',
        heading: '6. Subscription Fees, Billing & Refunds',
        paragraphs: [
          'Atlassian Marketplace subscriptions, renewals, taxes, and refunds are governed by Atlassian Marketplace billing terms. Direct B2B Order Forms are payable net 30 days and non-refundable except where required by law. We provide at least 30 days’ notice before renewal fee increases.',
        ],
      },
      {
        id: 'disclaimers',
        heading: '7. Disclaimers & Availability',
        paragraphs: [
          'EXCEPT AS EXPRESSLY STATED IN AN ORDER FORM, THE SERVICES ARE PROVIDED "AS IS" AND "AS AVAILABLE." VaultS3 disclaims implied warranties of merchantability, fitness for a particular purpose, and non-infringement.',
          'Backup and restore reliability depend on third-party platforms outside our control (Atlassian Jira Cloud REST APIs, rate limits, and your cloud storage provider). You are encouraged to run periodic test restores to verify recoverability.',
        ],
      },
      {
        id: 'liability',
        heading: '8. Limitation of Liability',
        bullets: [
          'Neither party is liable for indirect, incidental, special, consequential, punitive, or exemplary damages, or lost profits, goodwill, or data.',
          'VaultS3’s aggregate liability is capped at fees actually paid by Customer in the 12 months preceding the claim (or USD $100 for free plans).',
          'These limits do not exclude liability for fraud, willful misconduct, or liability that cannot be excluded under mandatory law.',
        ],
      },
      {
        id: 'indemnity-termination',
        heading: '9. Indemnification & Termination (Zero Lock-In)',
        paragraphs: [
          'Each party indemnifies the other for third-party claims arising from its respective breaches (Customer: unlawful data/bucket misconfiguration/AUP breach; VaultS3: third-party IP infringement by authorized use of our software).',
          'You may uninstall VaultS3 at any time. Uninstalling never deletes or locks backups inside your own bucket; operational metadata in VaultS3 is permanently deleted within 30 days of termination or written request.',
        ],
      },
      {
        id: 'governing-law',
        heading: '10. Governing Law & Changes',
        paragraphs: [
          'These Terms are governed by the laws of [JURISDICTION — e.g., State of Delaware, USA / India], excluding conflict-of-laws rules. Parties will negotiate disputes in good faith for 30 days prior to formal proceedings.',
          'Material updates will be communicated at least 15 days before taking effect. Contact legal@vaults3.app for questions or executed B2B agreements.',
        ],
      },
    ],
  },

  dpa: {
    key: 'dpa',
    shortLabel: 'DPA & Sub-Processors',
    title: 'Data Processing Addendum & Sub-Processors',
    subtitle: 'GDPR Article 28 DPA, Technical & Organizational Measures (TOMs), and authorized infrastructure list.',
    effectiveDate: 'December 25, 2026',
    lastUpdated: 'December 25, 2026',
    summary:
      'Includes EU SCCs (Module 2), UK IDTA, CCPA/CPRA Service Provider certification, 72-hour breach notification, and full sub-processor transparency. Email legal@vaults3.app for a countersigned PDF.',
    contactEmail: 'legal@vaults3.app',
    sections: [
      {
        id: 'dpa-instructions',
        heading: '1. Processing Instructions & Confidentiality',
        paragraphs: [
          'VaultS3 processes Personal Data strictly on Customer’s documented instructions to deliver backup orchestration, anomaly detection, dry-run-first restores, B2B authentication/RBAC, and alerts. All authorized personnel are bound by written confidentiality obligations.',
        ],
      },
      {
        id: 'breach-dsar',
        heading: '2. Breach Notification & DSAR Support',
        bullets: [
          '72-Hour Notice: Confirmed Personal Data Breaches affecting VaultS3-managed systems are reported without undue delay and within 72 hours.',
          'Zero Backup Exposure: Because VaultS3 never stores Jira backup payloads, metadata incidents do not expose Jira issues or attachments inside your bucket.',
          'DSAR & Audit Assistance: Reasonable assistance for data subject requests and annual security questionnaires / evidence packages.',
        ],
      },
      {
        id: 'international-transfers',
        heading: '3. International Transfers & CCPA/CPRA',
        bullets: [
          'EU Standard Contractual Clauses (Commission Implementing Decision (EU) 2021/914, Module Two — Controller-to-Processor) incorporated by reference.',
          'UK International Data Transfer Addendum (IDTA) and Swiss FADP adaptations apply as needed.',
          'CCPA/CPRA Service Provider: VaultS3 certifies it does not sell or share personal information or combine it outside the direct business relationship.',
        ],
      },
      {
        id: 'toms',
        heading: '4. Annex II — Technical & Organizational Measures',
        bullets: [
          'Zero Data Custody: In-memory streaming pipeline from Jira REST API v3 directly to Customer’s bucket.',
          'Encryption: TLS 1.2+ in transit; AES-256-GCM authenticated encryption for stored secrets; SSE-AES256 required on BYO-S3 templates.',
          'Supabase RLS Hardening: ENABLE + FORCE ROW LEVEL SECURITY on all tables, zero anon/authenticated/PUBLIC access, PostgREST disabled, immutable audit_logs trigger.',
          'Auth & Webhooks: Asymmetric JWKS verification (RS256 / ES256), Svix HMAC replay protection, anti-escalation RBAC, and instant session revocation.',
          'App Defense: Per-tenant rate limiting, SSRF filtering, .strict() Zod validation, 1 MB body limit, and strict security headers (CSP, HSTS, X-Frame-Options).',
        ],
      },
      {
        id: 'subprocessors',
        heading: '5. Annex III — Authorized Sub-Processors',
        table: {
          headers: ['Sub-Processor', 'Purpose', 'Data Processed', 'Region'],
          rows: [
            ['Atlassian Pty Ltd (Forge)', 'Jira Cloud Admin UI, FIT JWTs, hourly triggers', 'Tenant cloudId, invocation metadata', 'Global / customer residency'],
            ['Clerk, Inc.', 'B2B auth, Organizations, SSO/MFA, webhooks', 'Email, display name, org ID, role, session metadata', 'United States / global edge'],
            ['Supabase, Inc.', 'Managed PostgreSQL 16 (forced RLS)', 'Operational metadata, encrypted secrets, audit logs', 'Customer-selected region'],
            ['Fly.io, Inc.', 'Forge Remote API, workers, Redis queue', 'In-memory stream only; queue job IDs', 'Configured Fly.io region(s)'],
            ['Customer Storage (S3 / R2 / Azure)', 'Owned & controlled directly by Customer', 'Encrypted Jira backups & deduplicated blobs', 'Controlled solely by Customer'],
          ],
        },
        callout:
          'We give at least 15 days’ advance notice before adding any new infrastructure sub-processor so customers may review and object on reasonable data protection grounds.',
      },
    ],
  },

  security: {
    key: 'security',
    shortLabel: 'Trust & Security',
    title: 'Trust, Security & Vulnerability Disclosure',
    subtitle: 'Architectural guarantees, least-privilege IAM, encryption, and good-faith security research policy.',
    effectiveDate: 'December 25, 2026',
    lastUpdated: 'December 25, 2026',
    summary:
      'VaultS3 is designed around a worst-case threat model: even if our servers were compromised, our cross-account AWS IAM role has NO delete permissions and zero Jira backup payloads sit in our database.',
    contactEmail: 'security@vaults3.app',
    sections: [
      {
        id: 'zero-custody',
        heading: '1. Zero Customer Data Custody Architecture',
        bullets: [
          'Data streams directly through memory from Jira Cloud REST API v3 into your own S3, R2, or Azure bucket.',
          'PostgreSQL stores strictly metadata: tenant IDs, encrypted integration configs, schedules, run counts, SHA-256 manifest hashes, and audit logs.',
          'Logs strictly redact Authorization headers, cookies, API keys, passwords, SAS tokens, and ExternalIds.',
        ],
      },
      {
        id: 'least-privilege',
        heading: '2. Least-Privilege BYO-S3 (No Delete IAM)',
        paragraphs: [
          'AWS S3 uses cross-account sts:AssumeRole with a cryptographically random per-tenant ExternalId (vs3_...). We never accept static AWS access keys. Granted actions are strictly limited to ListBucket, GetBucketVersioning, GetEncryptionConfiguration, PutObject, and GetObject — zero s3:DeleteObject permissions.',
        ],
      },
      {
        id: 'auth-rls',
        heading: '3. Authentication, RBAC & Forced RLS',
        bullets: [
          'Dual verified auth: Atlassian Forge FIT JWTs and Clerk B2B Organization JWTs (RS256/ES256 only).',
          'Instant server-side session revocation blocks revoked tokens immediately before exp.',
          'Every Supabase table uses ENABLE + FORCE ROW LEVEL SECURITY with zero client-role privileges and PostgREST disabled.',
          'Append-only audit_logs enforced by both privilege revocation and PostgreSQL triggers.',
        ],
      },
      {
        id: 'disclosure',
        heading: '4. Responsible Disclosure & Safe Harbor',
        paragraphs: [
          'Report suspected vulnerabilities privately to security@vaults3.app with minimal reproduction steps. Anonymous reports are welcome.',
        ],
        table: {
          headers: ['Milestone', 'Target SLA'],
          rows: [
            ['Initial Acknowledgment', 'Within 48 hours'],
            ['Triage & Severity Classification', 'Within 5 business days'],
            ['Remediation Updates', 'Regular updates until resolved'],
          ],
        },
        callout:
          'Good-Faith Safe Harbor: We will not pursue legal action against researchers who act in good faith, avoid accessing or destroying customer data, avoid DoS/phishing, and allow reasonable remediation time before disclosure.',
      },
    ],
  },

  cookies: {
    key: 'cookies',
    shortLabel: 'Cookies & AUP',
    title: 'Cookie Policy & Acceptable Use',
    subtitle: 'Transparent browser storage disclosures, zero ad tracking, and platform acceptable use rules.',
    effectiveDate: 'December 25, 2026',
    lastUpdated: 'December 25, 2026',
    summary:
      'VaultS3 uses ZERO advertising, marketing, retargeting, or third-party analytics cookies — only strictly necessary session auth (Clerk) and local UI preferences.',
    contactEmail: 'privacy@vaults3.app',
    sections: [
      {
        id: 'cookies-table',
        heading: '1. Strictly Necessary Browser Storage',
        table: {
          headers: ['Mechanism', 'Key / Cookie', 'Purpose', 'Type'],
          rows: [
            ['localStorage', 'vaults3_theme', 'Stores dark/light UI theme preference', 'Functional / Essential'],
            ['localStorage', 'vaults3_tour_completed_v1', 'Remembers interactive tour completion', 'Functional / Essential'],
            ['localStorage', 'vaults3_pending_ref', 'Stores referral code if visited via ?ref=', 'Functional'],
            ['Cookies (Clerk)', '__session, __clerk_*', 'B2B session & CSRF protection in standalone console', 'Strictly Necessary'],
            ['Atlassian Forge', 'Managed by Atlassian', 'Embedded Custom UI iframe inside Jira Cloud', 'Strictly Necessary'],
          ],
        },
      },
      {
        id: 'managing-cookies',
        heading: '2. Managing Browser Storage',
        paragraphs: [
          'You may clear cookies or localStorage at any time through your browser settings. Clearing Clerk session cookies will sign you out of the standalone web console. No third-party ad-consent banner is required because we deploy no tracking or advertising cookies.',
        ],
      },
      {
        id: 'aup',
        heading: '3. Acceptable Use Policy',
        bullets: [
          'Do not violate laws, export controls, sanctions, or third-party rights.',
          'Do not attempt cross-tenant access, SSRF probing (169.254.169.254, RFC 1918, loopback), or rate-limit bypass.',
          'Do not abuse alert webhooks/emails for spam, phishing, or DoS attacks.',
          'Do not transmit malware or reverse-engineer the Services.',
        ],
      },
      {
        id: 'trademarks',
        heading: '4. Trademark Notices',
        paragraphs: [
          'Atlassian and Jira are registered trademarks of Atlassian Pty Ltd. Amazon S3 and AWS are trademarks of Amazon.com, Inc. Cloudflare R2 is a trademark of Cloudflare, Inc. Azure Blob Storage is a trademark of Microsoft Corporation. Clerk and Supabase are trademarks of their respective owners.',
        ],
      },
    ],
  },
};
