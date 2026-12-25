import React, { useEffect } from 'react';
import {
  ArrowLeft,
  Link2,
  Mail,
  Moon,
  Printer,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import { toast } from 'sonner';
import { BrandMark } from '../BrandMark';
import {
  LEGAL_DOC_ORDER,
  LEGAL_DOCS,
  type LegalDocKey,
} from './legalContent';
import './legal.css';

export interface LegalPageProps {
  activeDoc: LegalDocKey;
  onSelectDoc: (doc: LegalDocKey) => void;
  onBackShowcase: () => void;
  onOpenConsole: () => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  isForge?: boolean;
}

export const LegalPage: React.FC<LegalPageProps> = ({
  activeDoc,
  onSelectDoc,
  onBackShowcase,
  onOpenConsole,
  theme,
  onToggleTheme,
  isForge = false,
}) => {
  const doc = LEGAL_DOCS[activeDoc] ?? LEGAL_DOCS.privacy;

  useEffect(() => {
    document.title = `${doc.title} — VaultS3 Legal Center`;
  }, [doc.title]);

  const handleCopyLink = async () => {
    const shareUrl = `${window.location.origin}${window.location.pathname}#/legal/${doc.key}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      toast.success('Direct link copied');
    } catch {
      toast.success(`Link: #/legal/${doc.key}`);
    }
  };

  const scrollToSection = (sectionId: string) => {
    const el = document.getElementById(sectionId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  return (
    <div className="vs3-legal">
      <header className="vs3-legal-header">
        <div className="vs3-legal-header-inner">
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <button
              type="button"
              className="brand-btn"
              onClick={isForge ? onOpenConsole : onBackShowcase}
            >
              <BrandMark size={22} showWordmark subtitle="Legal" />
            </button>
          </div>

          <div className="vs3-legal-header-actions">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={isForge ? onOpenConsole : onBackShowcase}
            >
              <ArrowLeft size={14} strokeWidth={1.6} />
              {isForge ? 'Back to Console' : 'Showcase'}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => void handleCopyLink()}
            >
              <Link2 size={14} strokeWidth={1.6} />
              Copy link
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => window.print()}
            >
              <Printer size={14} strokeWidth={1.6} />
              Print / PDF
            </button>
            <button
              type="button"
              className="btn-icon"
              onClick={onToggleTheme}
              aria-label="Toggle color theme"
            >
              {theme === 'dark' ? (
                <Sun size={15} strokeWidth={1.6} />
              ) : (
                <Moon size={15} strokeWidth={1.6} />
              )}
            </button>
            {!isForge && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={onOpenConsole}
              >
                Open Console
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="vs3-legal-container">
        <nav className="vs3-legal-tabs" aria-label="Legal documents">
          {LEGAL_DOC_ORDER.map((key) => {
            const item = LEGAL_DOCS[key];
            const active = key === doc.key;
            return (
              <button
                key={key}
                type="button"
                className={`vs3-legal-tab ${active ? 'is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                onClick={() => {
                  onSelectDoc(key);
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
              >
                {item.shortLabel}
              </button>
            );
          })}
        </nav>

        <div className="vs3-legal-grid">
          <aside className="vs3-legal-toc" aria-label="Table of contents">
            <div className="vs3-legal-toc-title">On this page</div>
            {doc.sections.map((section) => (
              <button
                key={section.id}
                type="button"
                className="vs3-legal-toc-link"
                onClick={() => scrollToSection(section.id)}
              >
                {section.heading}
              </button>
            ))}
            <div
              style={{
                marginTop: 12,
                paddingTop: 12,
                borderTop: '1px solid var(--border-subtle)',
                fontSize: 12,
                color: 'var(--text-muted)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <ShieldCheck size={13} strokeWidth={1.6} />
                Zero-Custody Certified
              </span>
              <a
                href={`mailto:${doc.contactEmail}`}
                style={{
                  color: 'var(--text-primary)',
                  textDecoration: 'none',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <Mail size={13} strokeWidth={1.6} />
                {doc.contactEmail}
              </a>
            </div>
          </aside>

          <article className="vs3-legal-article">
            <div className="vs3-legal-hero">
              <div className="vs3-legal-meta mono">
                <span className="badge badge-accent">Effective {doc.effectiveDate}</span>
                <span>Last updated: {doc.lastUpdated}</span>
                <span>·</span>
                <span>Contact: {doc.contactEmail}</span>
              </div>
              <h1 className="vs3-legal-title">{doc.title}</h1>
              <p className="vs3-legal-subtitle">{doc.subtitle}</p>
            </div>

            <div className="vs3-legal-summary">
              <strong>Plain-English Summary</strong>
              {doc.summary}
            </div>

            {doc.sections.map((section) => (
              <section key={section.id} id={section.id} className="vs3-legal-section">
                <h2>{section.heading}</h2>

                {section.paragraphs?.map((para, i) => (
                  <p key={i}>{para}</p>
                ))}

                {section.bullets && (
                  <ul>
                    {section.bullets.map((bullet, i) => (
                      <li key={i}>{bullet}</li>
                    ))}
                  </ul>
                )}

                {section.table && (
                  <div className="vs3-legal-table-wrap">
                    <table className="vs3-legal-table">
                      <thead>
                        <tr>
                          {section.table.headers.map((h) => (
                            <th key={h}>{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {section.table.rows.map((row, ri) => (
                          <tr key={ri}>
                            {row.map((cell, ci) => (
                              <td key={ci}>{cell}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {section.callout && (
                  <div className="vs3-legal-callout">{section.callout}</div>
                )}
              </section>
            ))}
          </article>
        </div>
      </main>

      <footer className="vs3-legal-footer">
        <div className="vs3-legal-footer-inner">
          <span>
            © 2026 VaultS3 · Zero customer data custody · AWS S3, Cloudflare R2, Azure Blob
          </span>
          <span className="mono">
            Privacy: privacy@vaults3.app · Legal: legal@vaults3.app · Security: security@vaults3.app
          </span>
        </div>
      </footer>
    </div>
  );
};
