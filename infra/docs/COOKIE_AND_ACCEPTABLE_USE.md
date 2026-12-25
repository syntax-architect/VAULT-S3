# VaultS3 Cookie Policy, Acceptable Use & Responsible Disclosure

**Effective Date:** December 25, 2026  
**Last Updated:** December 25, 2026  
**Contacts:** `privacy@vaults3.app` | `security@vaults3.app`

---

## 1. Cookie & Browser Storage Policy

VaultS3 respects your privacy and uses **zero advertising, marketing, retargeting, or third-party behavioral tracking cookies**.

### Strictly Necessary Storage We Use

| Mechanism | Name / Key | Purpose | Duration | Type |
|---|---|---|---|---|
| **LocalStorage** | `vaults3_theme` | Remembers your dark/light UI theme preference | Persistent until cleared | Functional / Essential |
| **LocalStorage** | `vaults3_tour_completed_v1` | Prevents re-showing the interactive onboarding tour after completion | Persistent until cleared | Functional / Essential |
| **LocalStorage** | `vaults3_pending_ref` | Temporarily tracks a referral code during signup (if visited via `?ref=`) | Cleared on apply or browser clear | Functional |
| **Session Cookies / Tokens** | `__session`, `__clerk_*` *(set by Clerk only when signed into standalone web console)* | Maintains authenticated B2B session & CSRF protection | Session / configured TTL | Strictly Necessary |
| **Atlassian Forge Context** | Managed by Atlassian inside Jira Cloud | Runs the embedded Custom UI iframe | Managed by Atlassian | Strictly Necessary |

Because we use only strictly necessary / functional storage and **no tracking or advertising cookies**, no third-party ad-consent banner is required. You can clear cookies or local storage at any time via your browser settings (note: clearing auth cookies will sign you out).

---

## 2. Acceptable Use Policy (AUP)

To keep VaultS3 safe and reliable for every tenant, you may not use the Services to:
- Violate any applicable law, regulation, export rule, or third-party rights;
- Store, transmit, or trigger processing of unlawful content, malware, ransomware, or exploit payloads;
- Attempt unauthorized access to other tenants' metadata, storage buckets, APIs, or cloud metadata endpoints (`169.254.169.254`, private RFC 1918 networks, loopback addresses);
- Send automated abuse traffic, denial-of-service floods, or bypass per-tenant rate limits;
- Abuse Slack/Teams/Email/Webhook alert channels for unsolicited spam or phishing;
- Reverse-engineer, copy, resell, or redistribute VaultS3 without written authorization.

Violations may result in immediate rate-limiting, webhook disabling, session revocation, or account suspension.

---

## 3. Responsible Security Disclosure & Safe Harbor

If you believe you have discovered a security vulnerability in VaultS3, please disclose it privately to **`security@vaults3.app`** with:
- A clear description and affected endpoint/component;
- Minimal reproducible steps or proof-of-concept;
- Your contact details (optional — anonymous reports accepted).

### Response Targets
- **Initial Acknowledgment:** Within **48 hours**
- **Triage & Severity Assessment:** Within **5 business days**
- **Remediation Updates:** Regular status updates until resolved

### Good-Faith Safe Harbor
We will not pursue legal action against researchers who:
1. Act in good faith without accessing, modifying, exfiltrating, or destroying customer data;
2. Avoid denial-of-service attacks, spam, or social engineering against staff or customers;
3. Report findings privately and allow reasonable time to remediate before public disclosure.

---

## 4. Notices & Trademarks

- "Atlassian" and "Jira" are registered trademarks of Atlassian Pty Ltd. VaultS3 is an independent software product built on Atlassian Forge.
- "Amazon S3" and "AWS" are trademarks of Amazon.com, Inc.
- "Cloudflare R2" is a trademark of Cloudflare, Inc.
- "Azure Blob Storage" is a trademark of Microsoft Corporation.
- "Clerk" and "Supabase" are trademarks of their respective owners.
