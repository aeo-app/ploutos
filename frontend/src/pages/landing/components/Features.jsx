import { SectionHead } from './ui';

const ICON = { width: 28, height: 28, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true };

const FEATURES = [
  { title: 'AI search visibility', text: 'See if ChatGPT, Gemini, Claude and Google’s AI answers recommend you for the questions your customers ask. Read their exact answers and the websites they learned from.',
    icon: <svg {...ICON}><circle cx="11" cy="11" r="7" /><path d="M21 21l-4.3-4.3" /></svg> },
  { title: 'Competitor tracking', text: 'See which businesses AI recommends instead of you, for how many questions, and how strong their websites are.',
    icon: <svg {...ICON}><path d="M18 20V10M12 20V4M6 20v-6" /></svg> },
  { title: 'Website check & backlinks', text: 'We check what Google and AI need from your site, like speed, a sitemap and schema, and list the real websites that link to competitors but not to you.',
    icon: <svg {...ICON}><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z" /></svg> },
  { title: 'A plan for every question', text: 'Pick the questions you want to win. We show the page to add, what to write on it and a week-by-week plan, for AI and Google.',
    icon: <svg {...ICON}><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1" /></svg> },
  { title: 'Blogs & social posts', text: 'Full blogs and captions that answer what customers ask, plus matching business descriptions for Google and LinkedIn, in your brand voice.',
    icon: <svg {...ICON}><path d="M17 20H7a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h7l5 5v9a2 2 0 0 1-2 2z" /><path d="M9 13h6M9 17h4" /></svg> },
  { title: 'Images & posters', text: 'On-brand posters with your logo and contact details, made from your business and services. No designer needed.',
    icon: <svg {...ICON}><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="9" cy="9" r="2" /><path d="M21 15l-5-5L5 21" /></svg> },
  { title: 'Reels & short videos', text: 'Script, voiceover, music and captions, made for Instagram, Facebook and YouTube Shorts. Send us your photos and we use them.',
    icon: <svg {...ICON}><rect x="2" y="5" width="15" height="14" rx="2" /><path d="M22 8l-5 4 5 4z" /></svg> },
  { title: 'Auto-posting everywhere', text: 'Instagram, Facebook, LinkedIn, YouTube and Google Business Profile, posted on schedule once you approve.',
    icon: <svg {...ICON}><path d="M22 2L11 13" /><path d="M22 2l-7 20-4-9-9-4 20-7z" /></svg> },
  { title: 'Monthly progress report', text: 'Every month we check again and update your report, so you see what changed. Download it as a PDF to share with your team.',
    icon: <svg {...ICON}><path d="M3 17l6-6 4 4 8-8" /><path d="M14 7h7v7" /></svg> },
];

export default function Features() {
  return (
    <section id="features" className="sec">
      <div className="sec-in">
        <SectionHead eyebrow="What you get" title="Everything you need to show up in AI answers."
          lead="See where you stand, fix what’s holding you back, and get content made and posted. A full marketing team, without the hiring." />
        <div className="features">
          {FEATURES.map((f) => (
            <div className="feature" key={f.title}>
              {f.icon}
              <h3>{f.title}</h3>
              <p>{f.text}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
