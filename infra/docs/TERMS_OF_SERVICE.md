# VaultS3 Terms & Conditions (Terms of Service)

**Effective Date:** December 25, 2026  
**Last Updated:** December 25, 2026  
**Product:** VaultS3 — Zero-Custody BYO-S3 Backup & Granular Restore for Jira Cloud  
**Provider:** `[YOUR LEGAL ENTITY NAME]` ("VaultS3", "we", "us", "our")  
**Legal Contact:** `legal@vaults3.app`

> **Notice:** These Terms & Conditions form a binding agreement between VaultS3 and the organization accessing or installing the Services ("Customer", "you", "your"). If you access VaultS3 through the **Atlassian Marketplace**, Atlassian's Marketplace Terms of Use also apply and prevail solely to the extent of any direct conflict regarding Marketplace billing and licensing.

---

## 1. Acceptance & Authority

By installing VaultS3 from the Atlassian Marketplace, creating or joining a Clerk B2B organization, or calling our APIs, you represent that:
1. You have full legal authority to bind your organization to these Terms; and
2. You are accessing the Services strictly for business or organizational purposes (not as a consumer).

## 2. Description of Services

VaultS3 provides software-as-a-service tooling for Jira Cloud that enables:
- Automated and manual streaming backups directly to Customer-owned object storage (**AWS S3, Cloudflare R2, or Azure Blob Storage**);
- Content-addressed SHA-256 attachment deduplication and integrity verification;
- Mass-Deletion Anomaly Guard alerting;
- Dry-Run-First granular restore (single issue, JQL batch, or full project);
- Snapshot browsing, drift comparison, offline export helpers, and SOC 2 / ISO 27001 verification PDFs; and
- B2B organization role-based access control (RBAC) and session revocation powered by Clerk.

## 3. Customer Responsibilities & BYO-S3 Storage

Because VaultS3 operates a **Zero Customer Data Custody** model, **you retain sole ownership and control of your backup destination**. You are responsible for:
1. **Provisioning & Cost:** Maintaining your AWS S3, Cloudflare R2, or Azure Blob Storage account, bucket/container, encryption, versioning, and paying all cloud provider storage, egress, and API request fees directly.
2. **IAM & Security Configuration:** Preserving least-privilege access policies (including withholding `s3:DeleteObject` from VaultS3's cross-account role where supported), protecting your cloud credentials, and reviewing alert notifications.
3. **Retention & Legal Holds:** Configuring bucket lifecycle rules, Object Lock/WORM policies, and retention periods required by your compliance obligations.
4. **Restore Approval:** Reviewing every Dry-Run Diff Preview before clicking Execute. Restores modify live Jira Cloud data at your explicit direction.
5. **User Access:** Assigning appropriate RBAC roles (`owner`, `admin`, `operator`, `viewer`) and promptly suspending offboarded personnel.

## 4. License Grant & Intellectual Property

Subject to timely payment of applicable fees and compliance with these Terms, VaultS3 grants Customer a limited, non-exclusive, non-transferable, non-sublicensable, revocable license during the subscription term to use the Services for Customer's internal business operations.

- **VaultS3 IP:** We retain all right, title, and interest in the Services, source code, UI, documentation, trademarks, and improvements.
- **Customer Data:** You retain **100% ownership** of all Jira content, snapshots, attachments, manifests, and exported compliance reports. Nothing in these Terms transfers ownership of Customer Data to VaultS3.

## 5. Acceptable Use

You agree **not** to:
- Reverse-engineer, decompile, disassemble, or attempt to extract source code or cryptographic keys (except as permitted by mandatory law);
- Probe, scan, fuzz, or bypass authentication, RBAC, rate limits, SSRF guards, or tenant isolation controls outside an authorized security program;
- Use VaultS3 to transmit malware, unlawful material, or content violating third-party intellectual property or privacy rights;
- Abuse outbound webhooks or alert channels for spam, DDoS, or accessing internal/metadata network endpoints;
- Resell, sublicense, or share access with unauthorized third parties without written agreement; or
- Exceed published licensed user tiers or attempt to circumvent Atlassian Marketplace licensing.

## 6. Subscription Fees, Billing & Refunds

- **Atlassian Marketplace Subscriptions:** Fees, renewal cycles, upgrades/downgrades, taxes, and refunds are governed by Atlassian Marketplace billing terms and pricing displayed at checkout (including free tiers and Forge 0% revenue-share eligible plans where applicable).
- **Direct B2B Contracts:** Fees are payable net 30 days (unless otherwise stated on an Order Form) and are non-refundable except where required by law or expressly stated in an applicable Order Form.
- **Price Changes:** We will provide at least **30 days' prior notice** before any fee increase takes effect at the next renewal period.

## 7. Service Availability & Support

VaultS3 targets high availability for scheduled backup orchestration and API endpoints. However, backup execution and restore speed depend on external third-party platforms outside our control—including Atlassian Jira Cloud REST API rate limits, network conditions, and your cloud storage provider's availability. Scheduled maintenance and upstream Atlassian/cloud provider outages are excluded from availability commitments.

## 8. Confidentiality

Each party agrees to protect the other party's non-public confidential information using at least reasonable care (and no less care than it uses for its own confidential information), use it solely to perform obligations under these Terms, and restrict disclosure to personnel or sub-processors bound by equivalent confidentiality obligations.

## 9. Disclaimers & Warranties

TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, EXCEPT AS EXPRESSLY STATED IN THESE TERMS OR AN EXECUTED ORDER FORM, THE SERVICES ARE PROVIDED **"AS IS" AND "AS AVAILABLE"**. VAULTS3 DISCLAIMS ALL IMPLIED WARRANTIES, INCLUDING MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, AND NON-INFRINGEMENT. VAULTS3 DOES NOT GUARANTEE THAT BACKUPS WILL BE UNINTERRUPTED, ERROR-FREE, OR ABLE TO RECOVER DATA DELETED, CORRUPTED, OR MODIFIED INSIDE CUSTOMER'S OWN STORAGE BUCKET OR DUE TO UPSTREAM ATLASSIAN API CHANGES, REVOKED PERMISSIONS, OR EXPIRED CREDENTIALS.

**Customer is encouraged to perform periodic dry-run and test restores** to verify recoverability.

## 10. Limitation of Liability

TO THE MAXIMUM EXTENT PERMITTED BY LAW:
1. **No Consequential Damages:** Neither party shall be liable for indirect, incidental, special, consequential, punitive, or exemplary damages, or loss of profits, revenue, goodwill, or data (even if advised of the possibility of such damages).
2. **Liability Cap:** VaultS3's aggregate liability arising out of or relating to these Terms shall not exceed the total fees actually paid by Customer to VaultS3 in the **twelve (12) months** immediately preceding the event giving rise to the claim (or **USD $100** if Customer is on a free plan).
3. **Exceptions:** Nothing in these Terms limits liability for fraud, willful misconduct, death or personal injury caused by negligence, or liability that cannot be excluded under mandatory law.

## 11. Indemnification

- **By Customer:** You agree to defend and indemnify VaultS3 against third-party claims arising from (a) your breach of Acceptable Use, (b) unlawful Jira data or configurations you direct us to process, or (c) misconfiguration of your own storage bucket or credentials.
- **By VaultS3:** We will defend and indemnify Customer against third-party claims alleging that the VaultS3 software (used as authorized) directly infringes a valid patent, copyright, or trademark, excluding claims caused by Customer Data, third-party services, or unauthorized modifications.

## 12. Suspension & Termination

- **Termination by Customer:** You may stop using the Services and uninstall the app at any time.
- **Suspension / Termination by VaultS3:** We may suspend or terminate access if (a) you materially breach these Terms and fail to cure within 15 days of notice, (b) required to stop an active security threat, DDoS, or unlawful use, or (c) undisputed fees remain past due for 30 days.
- **Effect of Termination (Zero Lock-In):** Because backups reside exclusively in **your own bucket** in open `manifest.json` + gzipped JSONL format, uninstalling or terminating VaultS3 **never deletes or locks your backups**. Operational metadata in VaultS3's database is permanently deleted within **30 days** following termination or written request.

## 13. Export Compliance & Sanctions

You represent that you are not located in, or acting on behalf of an entity in, a jurisdiction subject to comprehensive trade sanctions or listed on any applicable restricted-party list, and will not use the Services in violation of export control laws.

## 14. Governing Law & Dispute Resolution

These Terms are governed by the laws of **`[JURISDICTION — e.g., State of Delaware, USA / India]`**, excluding conflict-of-laws rules. Before initiating formal proceedings, the parties agree to negotiate in good faith for **30 days** after written notice of a dispute. Exclusive venue for unresolved disputes shall be the competent courts located in **`[CITY, JURISDICTION]`**, unless mandatory law provides otherwise.

## 15. General Provisions

- **Entire Agreement:** These Terms, the [Privacy Policy](./PRIVACY_POLICY.md), the [Data Processing Addendum](./DATA_PROCESSING_ADDENDUM.md), and any Order Form constitute the entire agreement.
- **Severability & Waiver:** If any provision is unenforceable, remaining provisions stay in full effect. Failure to enforce a right is not a waiver.
- **Assignment:** Neither party may assign these Terms without consent, except in connection with a merger, acquisition, or sale of substantially all assets.
- **Force Majeure:** Neither party is liable for delays caused by events beyond reasonable control (natural disasters, war, internet/cloud outages, government actions).
- **Changes:** We may update these Terms with **15 days' advance notice** for material changes; continued use after the effective date constitutes acceptance.

## 16. Contact

- **Legal Inquiries:** `legal@vaults3.app`
- **Privacy / DPA:** `privacy@vaults3.app`
- **Security Reports:** `security@vaults3.app`
- **Address:** `[YOUR LEGAL ENTITY NAME, STREET ADDRESS, CITY, POSTAL CODE, COUNTRY]`
