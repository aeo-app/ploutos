import { SectionHead } from './ui';

const STEPS = [
  { title: 'See what AI says', text: 'We ask ChatGPT, Gemini, Claude and Google’s AI answers the questions your customers really ask, and see who they recommend.' },
  { title: 'Find the gaps', text: 'See which competitors AI picks instead of you, the websites it learns from, and what your own website is missing.' },
  { title: 'Create & publish', text: 'We make the pages, blogs, posters and reels that answer those questions. You approve, and we post them on schedule.' },
  { title: 'Track every month', text: 'Every month we check again, so you can see your progress in AI answers, on Google and against competitors.' },
];

export default function HowItWorks() {
  return (
    <section id="how" className="sec">
      <div className="sec-in">
        <SectionHead center eyebrow="How it works" title="How we get AI to recommend your business."
          lead="People now ask AI where to go, and AI answers with just a few names. We help make yours one of them, in four simple steps." />
        <div className="steps">
          {STEPS.map((s, i) => (
            <div className="step" key={s.title}>
              <div className="step-top"><span className="num" aria-hidden="true">{i + 1}</span><h3>{s.title}</h3></div>
              <p>{s.text}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
