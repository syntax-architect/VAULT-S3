import React, { useCallback, useEffect, useRef } from 'react';
import { ReactLenis, useLenis, type LenisRef } from 'lenis/react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { ArrowRight, FileCheck2 } from 'lucide-react';
import { HeroSection } from './HeroSection';
import { ArchitecturePipeline } from './ArchitecturePipeline';
import { InteractiveDiffTeaser } from './InteractiveDiffTeaser';
import { PricingComparison } from './PricingComparison';
import { VaultS3Mark } from './shared';
import './showcase.css';

gsap.registerPlugin(ScrollTrigger);

export interface ShowcasePageProps {
  onOpenConsole: (tab?: 'overview' | 'snapshots' | 'restore' | 'setup' | 'settings') => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
}

const LenisScrollTriggerSync: React.FC = () => {
  const lenis = useLenis(() => {
    ScrollTrigger.update();
  });

  useEffect(() => {
    if (!lenis) return;
    ScrollTrigger.refresh();
  }, [lenis]);

  return null;
};

export const ShowcasePage: React.FC<ShowcasePageProps> = ({
  onOpenConsole,
  theme,
  onToggleTheme,
}) => {
  const lenisRef = useRef<LenisRef>(null);

  useEffect(() => {
    const updateTicker = (time: number) => {
      lenisRef.current?.lenis?.raf(time * 1000);
    };

    gsap.ticker.add(updateTicker);
    gsap.ticker.lagSmoothing(0);

    const refreshTimer = window.setTimeout(() => ScrollTrigger.refresh(), 120);

    return () => {
      window.clearTimeout(refreshTimer);
      gsap.ticker.remove(updateTicker);
      gsap.ticker.lagSmoothing(500, 33);
    };
  }, []);

  const handleNavigate = useCallback((targetId: string) => {
    const lenis = lenisRef.current?.lenis;
    if (targetId === 'top') {
      if (lenis) {
        lenis.scrollTo(0, { duration: 0.9 });
      } else {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
      return;
    }

    const el = document.getElementById(targetId);
    if (!el) return;

    if (lenis) {
      lenis.scrollTo(el, { offset: -64, duration: 0.9 });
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
        lerp: 0.09,
      }}
    >
      <div className="vs3-showcase" data-showcase-theme={theme}>
        <LenisScrollTriggerSync />
        <HeroSection
          onOpenConsole={onOpenConsole}
          onNavigate={handleNavigate}
          theme={theme}
          onToggleTheme={onToggleTheme}
        />

        <main>
          <ArchitecturePipeline />
          <InteractiveDiffTeaser onOpenConsole={onOpenConsole} />
          <PricingComparison />
        </main>

        <footer className="vs3-footer">
          <div className="vs3-container">
            <div className="vs3-footer-inner">
              <div className="vs3-footer-left">
                <div className="vs3-brand" style={{ cursor: 'default' }}>
                  <VaultS3Mark size={20} />
                  <span className="vs3-brand-name">VaultS3</span>
                  <span className="vs3-brand-ver">Jira Cloud BYO-S3</span>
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
              <span className="vs3-mono">Atlassian Marketplace · Forge 0% revenue-share tier</span>
            </div>
          </div>
        </footer>
      </div>
    </ReactLenis>
  );
};
