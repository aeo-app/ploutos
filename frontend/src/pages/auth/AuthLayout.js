import React from 'react';
import { motion } from 'framer-motion';
import s from './Auth.module.css';
import aeoIcon from '../../assets/screens/aeo-icon.png';

// Same line icons as the landing page's Features cards.
const ICON = { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true };

const FEATURES = [
  { title: 'AI visibility check', text: 'See if ChatGPT, Gemini, Claude and Google AI Overviews recommend you.',
    icon: <svg {...ICON}><circle cx="11" cy="11" r="7" /><path d="M21 21l-4.3-4.3" /></svg> },
  { title: 'Competitors & sources', text: 'See who AI recommends instead of you, and the websites it learns from.',
    icon: <svg {...ICON}><path d="M18 20V10M12 20V4M6 20v-6" /></svg> },
  { title: 'Content made & posted', text: 'Blogs, posters and reels for your brand, posted after you approve.',
    icon: <svg {...ICON}><path d="M22 2L11 13" /><path d="M22 2l-7 20-4-9-9-4 20-7z" /></svg> },
];

/** The AEO icon, used wherever the sign-in pages used to show a search icon. */
function AeoIcon({ className }) {
  return <img src={aeoIcon} alt="AEO-APP.ai" className={className} draggable="false" />;
}

export function AuthLayout({ children }) {
  return (
    <div className={s.shell}>
      {/* ── Left brand panel ── */}
      <div className={s.brand}>
        <div className={s.blob + ' ' + s.blob1} />
        <div className={s.blob + ' ' + s.blob2} />

        {/* Logo */}
        <div className={s.brandLogo}>
          <div className={s.brandLogoMark}>
            <AeoIcon className={s.brandLogoImg} />
          </div>
          <div>
            <div className={s.brandLogoText}>aeo-app<span style={{ color: '#B5AEFF' }}>.ai</span></div>
            <div className={s.brandLogoSub}>Your AI Growth Hacker</div>
          </div>
        </div>

        {/* Sonar animation */}
        {/* <div className={s.sonarArea}>
          <div className={s.sonarCenter}><AeoIcon className={s.sonarCenterImg} /></div>
          {[0.7, 1.4, 2.1].map((delay, i) => (
            <div key={i} className={s.sonarRing} style={{ animationDelay: `${delay}s` }} />
          ))}
        </div> */}

        {/* Headline */}
        <h1 className={s.brandHeadline}>
          Rank in the answers,<br/>
          <span className={s.brandGrad}>not just the links</span>
        </h1>
        <p className={s.brandDesc}>
          See if AI tools recommend your business, find out why competitors win, and get the content that fixes it.
        </p>

        {/* Features */}
        <div className={s.features}>
          {FEATURES.map(f => (
            <div key={f.title} className={s.feature}>
              <div className={s.featureIcon}>{f.icon}</div>
              <div className={s.featureText}>
                <span className={s.featureTitle}>{f.title}</span>
                {f.text}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* ── Right panel with glass card ── */}
      <div className={s.right}>
        <motion.div
          className={s.card}
          initial={{ opacity: 0, y: 24, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.42, ease: [0.34, 1.06, 0.64, 1] }}
        >
          {children}
        </motion.div>
      </div>
    </div>
  );
}
