import React, { useEffect, useRef, useState } from 'react';
import { usePayment } from '../context/PaymentContext';
import { Icon } from './Icon';

/** True while any part of `ref`'s element is on screen. Without IntersectionObserver it is always true. */
export function useInView(ref) {
  const [inView, setInView] = useState(true);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting), { threshold: 0 });
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
  return inView;
}

/** Briefly true (for `ms`) each time the selection goes from none to some, so the Rank Me High button can draw the eye. */
export function useFirstPick(count, ms = 2400) {
  const [on, setOn] = useState(false);
  const before = useRef(count);
  useEffect(() => {
    const was = before.current;
    before.current = count;
    if (was === 0 && count > 0) {
      setOn(true);
      const t = setTimeout(() => setOn(false), ms);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [count, ms]);
  return on;
}

/**
 * The floating "Rank Me High" bar. It pops up at the bottom centre of the screen as soon as a question is ticked,
 * and stays while the questions list (`watchRef`) is on screen, so the next step is always in sight.
 * Same actions as before: `onRank` (open the content plan) and `onClear` (untick everything).
 */
export function RankMeBar({ count, onRank, onClear, watchRef }) {
  const { isPaid, passActive } = usePayment();
  const inView = useInView(watchRef);
  const cap = !isPaid && passActive ? 5 : null;        // the Starter Pass allows 5 chosen questions
  if (!count || !inView) return null;
  return (
    <div className="dv-rankbar dv-nopr" role="region" aria-label="Selected questions" data-testid="selbar">
      <span className="dv-rankbar-ico" aria-hidden="true"><Icon name="sparkles" size={18} /></span>
      <span className="dv-rankbar-txt" aria-live="polite">
        <b key={count} className="dv-rankbar-n">{count} question{count === 1 ? '' : 's'} selected{cap ? ` · ${count} of ${cap}` : ''}</b>
        <span className="dv-rankbar-hint">Press Rank Me High and we'll create the content for {count === 1 ? 'it' : 'them'}.</span>
      </span>
      <button type="button" className="dv-rankbar-clear" onClick={onClear}>Clear</button>
      <button type="button" className="dv-rankbar-go" onClick={onRank} data-testid="rank-me-bar"><Icon name="sparkles" size={16} />Rank Me High →</button>
    </div>
  );
}
