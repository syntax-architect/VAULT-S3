import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ReactLenis, useLenis, type LenisRef } from 'lenis/react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { ArrowRight, FileCheck2 } from 'lucide-react';
import { BrandMark } from '../BrandMark';
import { HeroSection } from './HeroSection';
import { ArchitecturePipeline } from './ArchitecturePipeline';
import { CapabilitiesBento, FinalCtaBand, MetricsBand } from './CapabilitiesBento';
import { InteractiveDiffTeaser } from './InteractiveDiffTeaser';
import { PricingComparison } from './PricingComparison';
import type { LegalDocKey } from '../legal/legalContent';
import './showcase.css';

gsap.registerPlugin(ScrollTrigger);

export interface ShowcasePageProps {
  onOpenConsole: (tab?: 'overview' | 'snapshots' | 'restore' | 'setup' | 'settings') => void;
  onOpenLegal?: (doc: LegalDocKey) => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
}

const LenisScrollTriggerSync: React.FC<{ paused: boolean }> = ({ paused }) => {
  const lenis = useLenis(() => {
    ScrollTrigger.update();
  });

  useEffect(() => {
    if (!lenis) return;
    if (paused) {
      lenis.stop();
    } else {
      lenis.start();
    }
  }, [lenis, paused]);

  return null;
};

export const ShowcasePage: React.FC<ShowcasePageProps> = ({
  onOpenConsole,
  onOpenLegal,
  theme,
  onToggleTheme,
}) => {
  const lenisRef = useRef<LenisRef>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const progressBarRef = useRef<HTMLDivElement>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    const updateTicker = (time: number) => {
      lenisRef.current?.lenis?.raf(time * 1000);
    };

    gsap.ticker.add(updateTicker);
    gsap.ticker.lagSmoothing(0);

    const mm = gsap.matchMedia();
    if (progressBarRef.current && pageRef.current) {
      mm.add('(prefers-reduced-motion: no-preference)', () => {
        gsap.fromTo(
          progressBarRef.current,
          { scaleX: 0 },
          {
            scaleX: 1,
            ease: 'none',
            force3D: true,
            scrollTrigger: {
              trigger: pageRef.current,
              start: 'top top',
              end: 'bottom bottom',
              scrub: true,
            },
          }
        );
      });
    }

    const refreshTimer = window.setTimeout(() => ScrollTrigger.refresh(), 220);

    return () => {
      window.clearTimeout(refreshTimer);
      mm.revert();
      gsap.ticker.remove(updateTicker);
      gsap.ticker.lagSmoothing(500, 33);
    };
  }, []);

  const handleLayoutChange = useCallback(() => {
    window.setTimeout(() => ScrollTrigger.refresh(), 280);
  }, []);

  const handleNavigate = useCallback((targetId: string) => {
    const lenis = lenisRef.current?.lenis;
    if (targetId === 'top') {
      if (lenis) {
        lenis.scrollTo(0, { duration: 0.75 });
      } else {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
      return;
    }

    const el = document.getElementById(targetId);
    if (!el) return;

    if (lenis) {
      lenis.scrollTo(el, { offset: -64, duration: 0.75 });
    } else {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, []);

  return (
    <ReactLenis
      ref={lenisRef}
      root
      options={{
        autoRaf: false,
        smoothWheel: true,
        lerp: 0.12,
        wheelMultiplier: 1,
        touchMultiplier: 1.5,
      }}
    >
      <div ref={pageRef} className="vs3-showcase" data-showcase-theme={theme}>
        <div
          ref={progressBarRef}
          className="vs3-scroll-progress"
          aria-hidden="true"
        />
        <LenisScrollTriggerSync paused={drawerOpen} />

        <HeroSection
          onOpenConsole={onOpenConsole}
          onNavigate={handleNavigate}
          onDrawerToggle={setDrawerOpen}
          theme={theme}
          onToggleTheme={onToggleTheme}
        />

        <main>
          <MetricsBand />
          <ArchitecturePipeline />
          <CapabilitiesBento onOpenConsole={onOpenConsole} onNavigate={handleNavigate} />
          <InteractiveDiffTeaser onOpenConsole={onOpenConsole} />
          <PricingComparison onLayoutChange={handleLayoutChange} />
          <FinalCtaBand onOpenConsole={onOpenConsole} onNavigate={handleNavigate} />
        </main>

        <footer className="vs3-footer">
          <div className="vs3-container">
            <div className="vs3-footer-inner">
              <div className="vs3-footer-left">
                <div className="vs3-brand" style={{ cursor: 'default' }}>
                  <BrandMark size={24} showWordmark subtitle="Jira Cloud BYO-S3" />
                </div>
                <p className="vs3-footer-note">
                  Built on Atlassian Forge + Forge Remote with strict tenant isolation. Every backup
                  run outputs a SHA-256 verified manifest and auditor-ready SOC 2 / ISO 27001
                  verification PDF proving encryption, versioning, and last restore test.
                </p>
              </div>

              <div className="vs3-footer-right">
                <span
                  className="vs3-hero-proofitem"
                  style={{ fontSize: 12.5, color: 'var(--sc-text-secondary)' }}
                >
                  <FileCheck2 size={14} strokeWidth={1.5} style={{ color: 'var(--sc-accent)' }} />
                  <span>SOC 2 &amp; ISO 27001 evidence PDF included</span>
                </span>
                <button
                  type="button"
                  className="vs3-btn vs3-btn--primary"
                  onClick={() => onOpenConsole('overview')}
                >
                  <span>Open Admin Console</span>
                  <ArrowRight size={14} strokeWidth={1.75} />
                </button>
              </div>
            </div>

            <div className="vs3-footer-bottom">
              <span>Zero customer data custody · AWS S3, Cloudflare R2, Azure Blob</span>
              <nav
                aria-label="Legal links"
                style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}
              >
                {(
                  [
                    ['privacy', 'Privacy Policy'],
                    ['terms', 'Terms & Conditions'],
                    ['dpa', 'DPA & Sub-Processors'],
                    ['security', 'Security'],
                    ['cookies', 'Cookies & AUP'],
                  ] as Array<[LegalDocKey, string]>
                ).map(([docKey, label]) => (
                  <button
                    key={docKey}
                    type="button"
                    onClick={() => {
                      if (onOpenLegal) {
                        onOpenLegal(docKey);
                      } else {
                        window.location.hash = `#/legal/${docKey}`;
                      }
                    }}
                    style={{
                      background: 'none',
                      border: 0,
                      padding: 0,
                      color: 'var(--sc-text-secondary)',
                      fontSize: 12,
                      cursor: 'pointer',
                    }}
                  >
                    {label}
                  </button>
                ))}
              </nav>
            </div>
          </div>
        </footer>
      </div>
    </ReactLenis>
  );
};
